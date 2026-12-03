# 节点动作与资源生命周期

Cardbench 按卡协调写入。归档卡片 A 时，用户仍可阅读 A、编辑 B、贴新卡，也可连接 B 与 C。从 B 连到 A 的操作会占用 A 和 B 两张卡，要等 A 完成归档并恢复为可写状态。[HTTP 接口与快照](integrations.md)

## 节点身份与关联

每张卡本身就是一棵树的根，根的 `nodeId` 等于 `card.id`。根在建立讨论前通常没有独立的 `Thread` 记录。子节点使用 `thread.id`，以 `cardId` 标记所属卡。`parentThreadId` 表达大纲层级，`sessionId` 绑定原生讨论。

根和子节点都可作为关联端点。两个端点间可有一条无向记录，或分别向对方建立有向记录。两条相反的有向记录画成双箭头，解除其中一个方向只改变对应记录的修订。无向关联从任一端操作都使用同一记录和修订号。

```mermaid
classDiagram
    class Card {
        id
        status
        pendingAction
        rev
    }
    class Thread {
        id
        cardId
        parentThreadId
        sessionId
        archivedAt
        pendingAction
        rev
    }
    class Endpoint {
        cardId
        nodeId
    }
    class Position {
        id
        x
        y
        z
        rev
    }
    class Edge {
        id
        directed
        deleted
        rev
    }
    class LocalOperation {
        verb
        phase
    }
    class HostArchiveActivity {
        verb
        cardId
        nodeId
    }
    Card "1" *-- "0..*" Thread : contains
    Card "1" -- "0..1" Position : canvas root
    Thread --> Thread : parentThreadId
    Edge --> "1" Endpoint : a
    Edge --> "1" Endpoint : b
    LocalOperation --> "1..*" ResourceKey : reserves
    HostArchiveActivity --> "1" Card : queues on
```

## 动作占用的资源

| 动作 | 面板登记的资源 | 接入方需要考虑的行为 |
| --- | --- | --- |
| 阅读、搜索、筛选、切页、折叠或聚焦节点框 | 无写入占用 | 正在操作的卡仍可查看。框内子节点的位置由层级投影得出，跨卡连线的真实端点保持。 |
| 贴卡、管理分组 | 贴卡框或分组目录 | 两个入口各自处理重复提交，均可与既有卡的归档并行。 |
| 改名、保存正文、移动、开聊、处理节点或删除 | 目标所属卡 | 同卡写入由 Host 排队。同一棵树的不同子节点也共用这条队列。 |
| 建立关联、解除关联或撤销解除 | 两个端点所属的卡 | Host 按卡 ID 的固定顺序取锁，在锁内校验类型冲突。同卡两端只占用一张卡。 |
| 核对归档或恢复结果 | 目标所属卡的核对入口 | 发起只读查询，同一面板在核对结束前只发出一次查询。 |

面板用本地记录避免用户重复发起冲突操作。其他窗口和插件仍可直接请求 Host，因此更新时应使用目标记录的修订号。例如，移动卡片检查 `position.rev`，修改正文检查 `card.rev`。永久删除使用预览返回的确认令牌。[修订号与删除接口](integrations.md)

## 归档与恢复的可见状态

| 从哪里读取 | 可观察到的事实 | 生命周期 |
| --- | --- | --- |
| 面板中的动作状态 | 当前请求正在等待回执或核对结果 | 属于当前客户端。离开面板仍可处理原请求，插件卸载时结束等待。 |
| 快照的 `archiveOperations` | Host 已接纳该卡的归档或恢复，可能仍在排队 | 进入和离开均改变整板 ETag。请求结束时移除，Host 重启后活动列表为空。 |
| 卡或节点的 `pendingAction` | 已记录待完成的归档或恢复方向 | 随白板数据保存，重启后仍可继续。执行中的请求也可能带此字段。 |
| 卡的 `status`、节点的 `archivedAt` | 已保存的卡或节点状态 | 整卡、节点单独归档和 DSH 侧栏归档分别记录归属。恢复整卡时，先前单独归档的节点仍留在归档中。 |
| `nativeArchiveStatus` | 本次查询所指节点绑定的原生会话是否仍存在、是否已归档 | 按节点重新查询。结果为 `null`、缺少该字段或读取失败时，保留待核对状态。 |
| 快照的 `deletions` | 已确认、尚未完成的永久删除计划 | 重启后可按原目标、模式和令牌继续。 |

### 核对一次归档请求

下图以卡 A 绑定了讨论会话为例。等待 A 的同时，B 的更新可独立完成。

```mermaid
sequenceDiagram
    actor U as 用户
    participant C as 客户端
    participant H as Cardbench Host
    participant S as 白板存储
    participant D as DSH 会话
    U->>C: 确认归档 A
    C->>H: archive(A, ifRev)
    H->>H: 登记 A 的活动并按卡排队
    H->>S: 保存归档方向
    H->>D: 归档绑定会话
    U->>C: 保存 B 的标题
    C->>H: update(B, ifRev)
    H-->>C: 返回 B 的新修订
    Note over C,H: 等待 A 的回执到期，Host 可继续执行
    C->>H: GET /api/cardbench/cards
    alt 当前活动包含 A
        H-->>C: A 已排队或仍在执行
    else 已无活动且留有归档待办
        H-->>C: pendingAction 与当前修订
    else 已写入目标状态
        H-->>C: 已归档的 A
    else 仍是原状态或读取失败
        C-->>U: 显示待核对结果
    end
```

面板最多等待归档或恢复写回执 15 秒。超时或收到不完整回执时，再发一次最多等待 6.5 秒的只读请求。用户点「再次核对」会重新读取。单独恢复原生会话时，即使写入返回 200，也要核对同一 `nodeId` 和 `sessionId` 的 `nativeArchiveStatus.archived` 已为 `false`。[原生状态查询](integrations.md)

```mermaid
stateDiagram-v2
    state "等待写回执" as Requesting
    state "读取当前状态" as Confirming
    state "待核对" as NeedsCheck
    [*] --> Requesting
    Requesting --> [*]: 已核实的结果或明确拒绝
    Requesting --> Confirming: 等待到期、回执不完整或单独恢复会话
    Confirming --> [*]: 已确认完成或目标已移除
    Confirming --> NeedsCheck: 执行中、存在待办或结果未明
    NeedsCheck --> Confirming: 再次核对
    NeedsCheck --> Requesting: 显式重试
    NeedsCheck --> [*]: 后续快照确认完成或移除
```

处理核对结果时，先查目标所属卡是否还有 `archiveOperations`。仍在执行时可稍后再读。若活动已结束且有 `pendingAction`，可以按当前修订完成待办。单节点还可撤销该节点的待办。读到原状态仍可能意味着原请求尚未到达，保留原目标供用户显式重试。若目标已改变所属卡、原生绑定或修订，应先展示当前状态与适用操作。[归档请求处理](../src/client/archive-request.js)
