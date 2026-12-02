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

## 开发快照的白板操作

`GET /api/cardbench/cards` 在原有 `cards`、`threads` 和 `kinds` 外返回 `groups`、`positions`、`edges`。各操作均通过上面的 dispatch 路径提交，`ifRev` 位于请求体顶层。

归档请求的当前活动随快照的 `archiveOperations` 返回。每项含 `verb`、`cardId`，节点操作另含 `nodeId`。排队和执行的请求都在此列，结束时移除；进入和离开均会改变 ETag。在旧 Host 上此字段可能缺失。磁盘上的 `pendingAction` 表示仍有归档步骤要完成，Host 重启后仍可用。写回执丢失时，先读完整快照，对照目标、修订号、活动和待办决定下一步。

单独恢复原生会话时，使用 `GET /api/cardbench/cards?nativeStatusFor=<nodeId>`。该读取总是重新求值，随快照返回 `nativeArchiveStatus`。Host 在活动会话或持久化记录中核实绑定身份后返回 `{ nodeId, sessionId, archived }`。缺少绑定、原生会话已移除或无法核实登记时返回 `null`。底层读取报错时整次查询可失败，调用方应保留待核对状态。普通快照的 ETag 不适用于该查询。[动作与故障恢复](resource-operations.md)

| 操作 | payload | 写入与重试 |
| --- | --- | --- |
| `createGroup` | `{ name, id? }` | 可选 ID 为 `g-` 加 32 个小写十六进制字符。用相同 ID 和名称重试可取得已创建的组，响应字段为 `group`。 |
| `renameGroup`、`deleteGroup` | `{ id, name }` 或 `{ id }` | 传读取时的 `group.rev`。删除会保留标记，展示该组成员时按「未分组」处理。 |
| `create`、`update` | 原卡片字段及可选的 `groupId` | 分组为单选。显式 `null` 表示未分组。旧卡缺少该字段时使用 `kind` 匹配仍可用的默认组。更新使用 `card.rev`。 |
| `moveCard` | `{ id, x, y }` | 接受有限的画布坐标，包括负值。首次定位传 0，否则传 `position.rev`，响应的 `position` 包含坐标、叠放次序 `z` 和新修订号。 |
| `addEdge`、`removeEdge` | `{ a: { cardId, nodeId }, b: { cardId, nodeId } }` | `a` 是起点，`b` 是终点。卡根使用 `nodeId = cardId`，其他节点使用其 `thread.id`。两个方向有各自的 ID 和修订号。`ifRev` 对应本方向的已知版本，从未创建时传 0。回执包含 `edge` 和表示本次是否写入的 `changed`。 |
| `planNodeDeletion` | `{ cardId, nodeId, mode }` | 返回只读的 `plan`。模式 `node` 会提升子节点，`subtree` 包括后代。向用户展示计划中的删除数量、保留的共享会话和迁移的关联。 |
| `deleteNode` | `{ cardId, nodeId, mode, token }` | 用户确认后，原样传回对应计划的令牌。范围已变化时返回 409，重新展示新计划并再次确认。若已确认的操作中断，可从白板快照的 `deletions` 取得待完成计划，以同一令牌重试。 |

显示有效关联时过滤 `edge.deleted`、已归档的卡和节点，以及正在归档或恢复的端点。恢复后可重用同一端点和边 ID。删除回执的 `edge.rev` 可用作撤销时的 `ifRev`，防止旧窗口覆盖之后的操作。修订冲突返回 HTTP 409，响应带回相应的现存记录。移动卡片和创建普通关联各用独立的修订号。

一次贴卡操作可在 `create` 的 `payload.requestId` 传入随机的 32 位小写十六进制字符串。丢失回执时用原键和原字段重试，Host 会返回这张卡的当前状态，包括后续改名或归档。用同一键提交其他内容会收到 HTTP 409 和 `card_create_conflict`。永久删除后，旧请求返回 HTTP 409 和 `card_create_retired`。主动再贴一张时应生成新键。省略 `requestId` 的旧调用每次创建新卡。

从旧开发版升级后，请重新读取白板快照和边 ID。旧版将无向关联的两个端点按 ID 排序。升级后两个方向都继承原修订号与删除状态，后续各自更新。
