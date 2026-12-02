# 将自己的数据贴到 Cardbench

要把一条构建报告放到已有卡片上并持续更新它，先用固定 ID 插入一个数据块，等构建状态变化时再替换同一块。插件、脚本和 Agent 可以共用这个约定。

## 插入第一份快照

通过已获 DSH 授权的客户端向 `/api/cardbench/dispatch` 发送 JSON 格式的 POST 请求。把示例中的 `payload.id` 换成实际卡片 ID。可通过 `GET /api/cardbench/cards` 获取它。

```json
{
  "verb": "insertBlock",
  "payload": {
    "id": "目标卡片ID",
    "block": {
      "id": "build-781",
      "type": "ci.build",
      "version": 1,
      "data": { "state": "running", "completed": 12, "total": 18 },
      "source": { "provider": "build-system", "externalId": "781", "label": "夜间构建" }
    }
  }
}
```

`block.id` 在一张卡内唯一。使用相同 ID 和内容重试，会返回已有数据。相同 ID 搭配不同内容会返回冲突。`type` 和正整数 `version` 描述数据格式，`data` 可以是任意 JSON 值。`source` 为可选字段，提供时必须填写 `provider`，还可附上 `externalId`、`label` 和不含凭据的 HTTP(S) `url`。

## 更新同一条记录

使用 `replaceBlock` 提交完整的新数据块，保持块 ID 不变。更新进度数值时沿用原有的 `block.version`，它表示数据格式的版本。并发检查使用的是**卡片**修订号，把刚读到的 `card.rev` 作为 `ifRev` 传入，HTTP 请求中它和 `verb` 同层。遇到修订冲突，先重读卡片，再决定如何合并。归档后仍可读取已有数据块，恢复卡片后可继续更新。

| 接入方式 | 读取 | 插入或更新 |
| --- | --- | --- |
| DSH Host 插件 | 注入 Cordis 服务 `cardbenchBlocks`，调用 `await ctx.cardbenchBlocks.getCard(id)` | 同一服务的 `insertBlock({ id, block })` 和 `replaceBlock({ id, block, ifRev })` 都返回 Promise |
| 已授权的 HTTP 客户端 | `GET /api/cardbench/cards` 获取白板快照。轮询时可将响应的 `ETag` 带入下一次请求的 `If-None-Match`，未变返回 304 | `POST /api/cardbench/dispatch`，使用上面的请求体 |
| DSH Agent | `cardbench({ action: 'get', id })` | `cardbench({ action: 'insertBlock', id, block })` 或 `cardbench({ action: 'replaceBlock', id, block, ifRev })` |

采样和凭据由接入方管理。一个块最多 64 KiB，一张卡最多 128 块，全部块序列化后合计最多 1 MiB。对温度、训练指标等高频数据，可在采集端保留原始序列，在白板上定期替换最近一段的快照，或用来源链接打开完整报告。

## 自定义展示

白板默认可以展示原始 JSON。客户端插件可注入 `cardbenchRenderers`，按 `type` 和 `version` 注册 React 组件。下面在已注入服务的客户端 `apply(ctx)` 中，用宿主的 React 显示构建进度。

```js
ctx.effect(() =>
  ctx.cardbenchRenderers.register('ci.build', 1, ({ block }) =>
    React.createElement('span', null, `${block.data.completed} / ${block.data.total}`)
  )
)
```

组件收到 `{ block, preview }`，可分别适配卡片预览和详情视图。支持多个数据版本时，可以为每种版本注册一个组件。卸载渲染器或组件出错时，白板会回退到原始 JSON。
