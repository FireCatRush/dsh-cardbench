# 数据接入与 HTTP 接口

本文适用于 **Cardbench 0.0.2 至 0.0.4**。脚本可以通过已获 DSH 授权的 HTTP 连接读写白板，Host 插件和 Agent 可调用数据块服务。接入已有系统时，用稳定的块 ID 标识外部记录，用卡片修订号处理并发更新。0.0.4 的画布从现有节点层级生成，移动整棵子树沿用根卡的位置修订。

## 向卡片写入构建进度

请求 `GET /api/cardbench/cards`，从 `cards` 中找到目标卡片的 `id` 和 `rev`。向 `POST /api/cardbench/dispatch` 发送以下 JSON，替换示例的卡片 ID。`payload.id` 指向卡片，`block.id` 标识该卡内的一条构建报告。

```json
{
  "verb": "insertBlock",
  "payload": {
    "id": "card-id-from-snapshot",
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

成功响应包含 `{ ok, card, block, inserted }`。重复提交同一个块 ID 和相同内容会返回已有块，`inserted` 为 `false`。同 ID 已被其他内容占用时，Host 返回 `409 block_conflict`。

构建完成后，用 `replaceBlock` 提交完整的新块，保留 `id`、`type`、`version` 和需要的来源信息。假设刚才响应中的 `card.rev` 是 `7`，可发出以下请求。

```json
{
  "verb": "replaceBlock",
  "ifRev": 7,
  "payload": {
    "id": "card-id-from-snapshot",
    "block": {
      "id": "build-781",
      "type": "ci.build",
      "version": 1,
      "data": { "state": "passed", "completed": 18, "total": 18 },
      "source": { "provider": "build-system", "externalId": "781", "label": "夜间构建" }
    }
  }
}
```

`block.version` 是生产者定义的数据格式版本。`ifRev` 用于并发检查，填写刚读到的**卡片修订号**。成功响应包含 `{ ok, card, block, replaced }`。遇到 `409 stale_revision`，先读取当前卡片并检查该块是否已被其他生产者更新，再决定如何合并。归档卡片上的块仍可读取，恢复卡片后可继续写入。

### 数据块格式与限制

| 字段 | 约定 |
| --- | --- |
| `id` | 卡内唯一的稳定字符串，最多 256 个 UTF-16 码元。 |
| `type`、`version` | 类型字符串与正整数版本，用于选择渲染器。例如 `ci.build` 和 `1`。 |
| `data` | 任意 JSON 值，包括 `null`。 |
| `source` | 可选。提供时须含 `provider`，可选 `externalId`、`label` 和不含嵌入凭据的 HTTP(S) `url`。 |

单块 JSON 序列化后最多 64 KiB，每卡最多 128 块，整个块数组最多 1 MiB，以 UTF-8 字节计。块内的对象或数组最多可嵌套 64 层（块本身为第 0 层）。高频采样可由接入方保存原始序列，定期将最近一段汇总写入卡片。

### 从插件或 Agent 接入

| 调用端 | 读取卡片 | 写入数据块 |
| --- | --- | --- |
| DSH Host 插件 | 注入 `cardbenchBlocks`，调用 `await ctx.cardbenchBlocks.getCard(id)`，取得 `{ card, threads }`。 | 同一服务的 `insertBlock({ id, block })` 和 `replaceBlock({ id, block, ifRev })` 返回 Promise。 |
| DSH Agent | `cardbench({ action: 'get', id })` | `cardbench({ action: 'insertBlock', id, block })` 或 `cardbench({ action: 'replaceBlock', id, block, ifRev })`。 |

客户端插件可以注入 `cardbenchRenderers`，在 `apply(ctx)` 中按类型和版本注册宿主 React 组件。

```js
ctx.effect(() =>
  ctx.cardbenchRenderers.register('ci.build', 1, ({ block }) =>
    React.createElement('span', null, block.data.completed + ' / ' + block.data.total)
  )
)
```

组件接收 `{ block, preview }`，可分别适配卡片预览和详情。注册函数返回注销函数，通过 `ctx.effect` 随插件卸载。缺少对应渲染器或组件出错时，Cardbench 展示原始 JSON。

## HTTP 请求与快照

`POST /api/cardbench/dispatch` 接受 `{ verb, payload, ifRev? }`。HTTP 成功响应包含 `ok: true` 和操作结果。错误响应包含 `ok: false`、`error`，部分错误还返回当前记录、待办或失败的节点。`POST /api/cardbench/discuss` 使用独立请求体。

`GET /api/cardbench/cards` 返回包括归档记录在内的白板快照。收到 `ETag` 后，可以在下次读取同一份完整快照时通过 `If-None-Match` 发送原值。返回 304 时沿用缓存，200 时采用新快照及其 ETag。

在 0.0.4 中，需要持续跟随白板的调用方可加 `Prefer: wait=8`。Host 在 `Preference-Applied: wait=8` 中确认支持。修订相同时，Host 等待变更，最多 8 秒。发生变更后返回新快照，等待到期且修订相同时返回 304。两种响应都可接着发起下一次条件读取。窗口隐藏时可取消请求，恢复时重新读取。旧 Host 或代理未返回确认头时，调用方应间隔轮询。

需要按位置和关联增量更新的可见客户端，可在同一 GET 上发送 `X-Cardbench-Sync: 1`。首次省略 `since`，消费完整快照并保存响应的 `X-Cardbench-Cursor`。后续使用 `?since=<编码后的游标>`，可同时指定 `Prefer: wait=8`。游标属于当前 Host 实例，调用方按不透明字符串处理。

| 响应的 `X-Cardbench-Sync` | 客户端动作 |
| --- | --- |
| `snapshot`，HTTP 200 | 用完整快照重建副本，保存新游标。卡片、分组、归档活动变化及历史过期都可能触发此响应。 |
| `delta`，HTTP 200 | 仅在 `X-Cardbench-From` 等于本地已应用游标时，按序应用 `ops`，全部成功后再保存响应游标。每项由 `table` 和 `put` 或 `remove` 构成。`put` 是完整公开记录，`remove` 是物理删除的记录 ID。带 `deleted: true` 的边仍有修订，须保留。 |
| `idle`，HTTP 204 | 保留副本与游标。 |
| 无协商响应头 | 使用原有完整快照接口。 |

遇到缺失操作、失序响应或连接中断，重新发起不带游标和条件头的 GET。窗口恢复可见时也可这样核对。写入继续使用各记录的 `ifRev`。POST 回执可用于立即显示结果，读游标只随 GET 推进。


| 快照字段 | 常用字段与读取方式 |
| --- | --- |
| `cards`、`kinds` | 卡片含 `id`、`title`、`body`、`kind`、`status`、`rev` 和可选的 `blocks`。`kinds` 列出 `idea`、`reference`、`reminder`。 |
| `threads` | 节点或讨论绑定含 `id`、`cardId`、`kind`、`title`、`sessionId`、`rev`。`sessionId: null` 表示尚未绑定，`parentThreadId` 指向父节点。卡片自身即根，根可没有单独的记录。 |
| `groups` | `{ id, name, rev, deleted }`。默认组尚未改名时 `name` 为 `null`，按 `id` 展示本地化名称。 |
| `positions` | `{ id, x, y, z, rev }`。`id` 是卡 ID，`z` 表示叠放次序。 |
| `edges` | `{ id, a, b, directed, deleted, rev }`。两端都是 `{ cardId, nodeId }`。`directed: true` 表示从 `a` 指向 `b`，`false` 表示无向。 |
| `edgeTypes` | 返回 `["directed", "undirected"]`。写关联前检查 Host 声明的类型。缺少该字段时应以只读方式展示关联，较早的 Host 可能忽略请求中的 `directed`。 |
| `deletions`、`archiveOperations` | 前者列出已确认、尚未完成的永久删除计划。后者列出当前 Host 已接纳的归档或恢复请求。 |

### 卡片、节点与讨论

| 动作 | 请求字段 | 返回与重试 |
| --- | --- | --- |
| `create` | `{ title, body?, kind?, groupId?, requestId? }` | 返回 `card`。同一次贴卡重试时沿用原 `requestId` 和创建字段。 |
| `update` | `{ id, title?, body?, kind?, groupId? }` | 传 `card.rev` 作为 `ifRev`，返回更新后的 `card`。 |
| `createNode` | `{ id, nodeId, title, parentThreadId? }`，`id` 为卡 ID | 返回 `thread`。省略父节点时挂到卡根。创建草稿时不分配原生会话。 |
| `renameThread` | `{ id, title }`，`id` 为节点 ID | 传 `thread.rev`，返回 `thread`。 |
| `archive`、`restore` | `{ id }`，`id` 为卡 ID | 传 `card.rev`。整卡恢复依保存的归档归属处理关联会话。 |
| `archiveThread`、`restoreThread`、`restoreNativeSession` | `{ id }`，`id` 为节点 ID | 传 `thread.rev`。前两项改变单个节点的归档状态。最后一项显式恢复该节点绑定的原生会话。 |

`create` 的 `payload.requestId` 标识一次贴卡，值为随机生成的 32 个小写十六进制字符。丢失回执时以原键、原字段重试，可取得原卡当前的状态，包括后续改名或归档。同键搭配不同内容会得到 `409 card_create_conflict`。卡已永久删除时得到 `409 card_create_retired`。主动另贴一张应使用新键。省略该字段时每次都创建新卡。

首次从节点开聊时，向 `POST /api/cardbench/discuss` 发送 `{ cardId, nodeId, message }`，其中 `message` 是非空首句。再次打开已有绑定时，只需 `{ cardId, nodeId }` 即可取回原 `sessionId`。从已有讨论新建分叉时，用 `sourceThreadId` 代替 `nodeId`。调用方可在首次请求中提供稳定的 `operationId`，省略时由 Host 生成。若卡片返回 `pendingDiscussion`，用户选择继续或结束尝试后，发送 `{ cardId, operationId, recovery: "resume" }` 或 `{ cardId, operationId, recovery: "dismiss" }`，使用待办中的操作 ID。

`GET /api/cardbench/latest-turn?cardId=<cardId>&nodeId=<nodeId>` 返回本分支最近一轮的原文。`state` 区分尚未绑定（`unbound`）、尚无本分支轮次（`empty`）和已有轮次（`turn`）。

### 分组、画布与连接

| 动作 | `payload` | 修订号与返回 |
| --- | --- | --- |
| `createGroup` | `{ name, id? }` | 可选 ID 为 `g-` 加 32 个小写十六进制字符。同 ID 和名称重试可取得原组，响应字段为 `group`。 |
| `renameGroup`、`deleteGroup` | `{ id, name }` 或 `{ id }` | 传 `group.rev`。删除后留下 `deleted: true`，其在板和归档成员均显示为未分组。 |
| `moveCard` | `{ id, x, y }` | 坐标可为负数，须为有限数，绝对值不超过 `Number.MAX_SAFE_INTEGER`。首次定位传 `ifRev: 0`，之后传 `position.rev`。返回 `position`。 |
| `addEdge`、`removeEdge` | `{ a: { cardId, nodeId }, b: { cardId, nodeId }, directed?: boolean }` | 默认有向。`ifRev` 可选，建议传入该记录已读的 `edge.rev`，首次创建传 0。返回 `{ ok, edge, changed }`，解除从未存在的边时 `edge` 为 `null`。 |

卡片只属于一个分组。`groupId: null` 表示未分组。旧卡无该字段时，以 `kind` 匹配仍可用的默认组。筛选时，已删除组的成员也归入未分组。

根端点使用 `nodeId = cardId`，其余端点使用 `thread.id`。有向边按顺序匹配，正反两条各有自己的 ID 和修订号。无向边允许从任一端添加或解除。同一对端点已有另一种类型的活动连接时，添加请求返回 `409 edge_type_conflict`，`conflicts` 列出冲突记录。更换类型前须先解除这些连接。

关系图隐藏已删除的边，以及端点已完成归档的边。归档或恢复进行中仍展示已有连线，暂时禁用这些端点的接线和解除操作。撤销解除时，使用回执中的端点、`directed` 和 `edge.rev` 重新添加。

### 核对归档结果

`archiveOperations` 的元素形如 `{ verb, cardId, nodeId? }`，包含排队和执行中的请求。活动进入或离开均会改变整板 ETag。`pendingAction` 是卡或节点上的持久待办。写回执未到时，以新快照核对所属卡的活动、目标状态和修订号，再决定是否需要用户重试。旧 Host 可能缺少活动字段，此时只能依据实际读到的持久状态。[动作模型与状态图](resource-operations.md)

单独恢复原生会话后，发送 `GET /api/cardbench/cards?nativeStatusFor=<nodeId>`。该查询每次重新求值，随整板快照返回 `nativeArchiveStatus`。同一绑定已核实且已经恢复时，结果为 `{ nodeId, sessionId, archived: false }`。仍在归档集时 `archived` 为 `true`。若值为 `null`、旧版缺少该字段或读取失败，应显示待核对并允许再次查询。普通快照的 ETag 不能用来确认这一结果。

### 永久删除与升级兼容

先以 `planNodeDeletion` 提交 `{ cardId, nodeId, mode }`。`mode: "node"` 只删所选节点，提升直接子节点。选中根时，直接子节点各自成为一张卡。`mode: "subtree"` 会删除所选节点及其后代。向用户展示 `plan` 中的范围和影响。

| 计划字段 | 含义 |
| --- | --- |
| `path`、`nodeCount`、`directChildren` | 目标的标题路径、将删除的节点数、目标的直接子节点数。 |
| `sessionCount`、`sharedSessionCount`、`missingSessionCount` | 将删除的独占原生会话数、保留的共享会话数，以及待清理绑定中已找不到的独占会话数。 |
| `edgeCount`、`rewiredEdgeCount` | 将删除、将随节点迁移的活动边记录数。互为反向的两条记录各计一次，无向边计一次。 |

用户确认后，调用 `deleteNode` 并发送 `{ cardId, nodeId, mode, token }`，其中 `token` 来自这份计划。若收到 `409 stale_revision`，重新读取范围、展示新计划并取得确认。若已确认的操作中断，可用快照 `deletions` 中的原令牌继续。成功结果含 `deletedNodeIds`、`promotedCardIds` 和 `deletedCard`。再次发送已完成的同一请求会得到 `alreadyDeleted: true`。

存储 v5 支持从 v1 至 v4 升级。直接从 v3 升级时保留无向关联；v4 已保存的记录保留方向、修订号和删除标记。升级后重新读取快照和边 ID。正在执行的旧删除计划可继续使用原确认令牌。[存储与动作实现](../src/host/directed-edges.js)
