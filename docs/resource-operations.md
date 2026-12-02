# 节点动作与资源生命周期

## ADR · 按资源协调写入（2026-12-03）

**问题。** 用户在 A 卡点归档，DSH 可能已经接纳请求，但浏览器一直收不到回执。原控制器按全板累计未完成的写入，导致 B 卡也不能编辑。即使用户刷新，磁盘上同一个 `pendingAction` 又可能表示两件事：Host 正在操作原生会话，或上次执行已经停止，留下了一步需要继续。

**决定。** 沿用节点身份、组件式数据和处理动作的服务。所属卡是大多数写操作的并发边界。浏览器为一次动作登记它要使用的全部资源，视图订阅相应资源。Host 继续按卡排队并检查修订号。涉及磁盘、原生会话的操作使用已有的持久化进度。网络回执的等待记录只存在于内存。这样可以从真实动作推导出哪些控件可用，无须给节点添加一个涵盖编辑、接线、归档和删除的总状态枚举。

**权衡。** 单个节点的 `busy` 无法表达整卡归档和跨卡边，也无法应对多窗口。完整 ECS 的系统调度、逐帧查询和专用存储在当前请求驱动的插件里没有对应需求。按卡互斥会让同一棵树内两个子节点的写入等待彼此；若将来要并行，须同时拆分 Host 锁、根提升和会话归属的事务边界。[Host 写入队列](../src/host/board.js) · [浏览器资源登记](../src/client/operations.js)

## UML 对象关系

图中的类型描述职责和数据，JS 的实现使用普通记录、工厂函数和闭包。根节点沿用卡 ID，子节点沿用讨论记录 ID。有向边的两个端点都由卡 ID 和节点 ID 定位；父路径只负责确定大纲层次。

```mermaid
classDiagram
    class Card {
        id
        rev
        status
        pendingAction
    }
    class Thread {
        id
        cardId
        parentThreadId
        sessionId
        rev
    }
    class Endpoint {
        cardId
        nodeId
    }
    class DirectedEdge {
        id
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
    DirectedEdge --> "1" Endpoint : source
    DirectedEdge --> "1" Endpoint : target
    LocalOperation --> "1..*" ResourceKey : reserves
    HostArchiveActivity --> "1" Card : serializes on
```

| 操作 | 浏览器登记的资源 | 当 A 正在归档时 |
| --- | --- | --- |
| 打开详情、切页、筛选、查看大纲 | 读操作 | 仍可读 A、B，状态显示在对应卡上 |
| 从底部贴卡、管理分组 | 贴卡框、分组目录各自独立 | 可继续贴新卡和管理分组 |
| 改名、保存正文、移动、开始讨论、归档节点、永久删除 | 目标所属卡 | A 的冲突写入等待，B 可继续 |
| 建立、解除、撤销一条有向边 | 起点卡和终点卡，同卡只登记一次 | B → A 等待；B → C 可执行 |
| 再次核对归档结果 | 指定目标的只读快照 | 可核对，不会重发归档 |

Host 决定写入能否成立。分组有自己的修订号，跨卡关联按一致的顺序取得两端的锁。永久删除先展示计划，再校验确认令牌，独占会话与共享项目文件有各自的处理规则。[分组](../src/host/groups.js) · [关联](../src/host/canvas.js) · [永久删除](../src/host/node-delete.js)

## UML 时序 · A 的归档回执丢失

```mermaid
sequenceDiagram
    actor U as 用户
    participant C as 浏览器控制器
    participant H as Cardbench Host
    participant S as 白板存储
    participant D as DSH 会话
    U->>C: 确认归档 A
    C->>H: archive(A, ifRev)
    H->>H: 登记 A 的活动并进入卡队列
    H->>S: 写入原生归档待办
    H->>D: 归档绑定的会话
    U->>C: 保存 B 的新标题
    C->>H: update(B, ifRev)
    H->>S: 在 B 的锁内保存
    H-->>C: 返回 B 的新修订
    Note over C,H: A 的写回执等待超时，原生操作仍可继续
    C->>H: 新的 GET，读取当前结果
    alt Host 仍在执行
        H-->>C: archiveOperations 包含 A
        C-->>U: 显示宿主仍在处理
    else 已停止且存在 pendingAction
        H-->>C: 返回持久待办与当前修订
        C-->>U: 提供恢复操作
    else 已写入目标状态
        H-->>C: 返回归档后的 A
        C-->>U: 将 A 显示在归档箱
    else 证据不足或读取失败
        C-->>U: 显示结果待核对
    end
```

浏览器最多等待写回执 15 秒。超时或回执无法验证时，单独发一次最多等待 6.5 秒的读取。「再次核对」也只读取数据。显式重试使用当前目标、绑定和修订，迟到的原回执不会结算第二次。DSH 即使找不到会话也可能确认已清除归档标记。单独恢复会话收到 HTTP 200 后，客户端仍要核对同一原生会话存在且已解除归档。[回执核对](../src/client/archive-request.js) · [读取接口](integrations.md)

## 故障恢复与验收

下面的状态属于一次浏览器动作。Host 与磁盘的进度由每次读取独立观察。

```mermaid
stateDiagram-v2
    [*] --> Requesting
    Requesting --> [*]: 可验证的成功回执或明确拒绝
    Requesting --> Confirming: 超时或回执不完整
    Confirming --> [*]: 已确认结果
    Confirming --> NeedsCheck: 仍在执行、留有待办或结果不明
    NeedsCheck --> Confirming: 用户再次核对
    NeedsCheck --> Requesting: 用户显式重试可重放的动作
    NeedsCheck --> [*]: 刷新发现操作完成或目标移除
```

| 可观察到的事实 | 用户能做什么 | 保存位置 |
| --- | --- | --- |
| 浏览器在等请求，或在读快照 | 继续阅读和处理独立资源 | 当前客户端，插件卸载时清理 |
| Host 仍持有已排队或执行中的归档请求 | 等待或核对进度 | 当前 Host 实例，成功和失败都会清理 |
| Host 已停止，卡或节点仍有待办 | 使用当前修订完成归档或恢复 | 白板磁盘；重启后可见 |
| 原生会话由整卡、节点或侧栏单独归档 | 按记录的归属恢复；侧栏归档可显式恢复 | 白板归属记录和 DSH 原生登记 |
| 删除已得到确认但未完成 | 按原计划继续删除，保留共享资源 | 已接纳的删除作业与收据 |

从两个窗口复验：在 A 有绑定会话时提交归档，延迟其中一个窗口的写回执。在另一张卡保存标题并贴一张新卡，尝试 B → A 和 B → C，再核对 A 的原生归档。分别让写入成功、在原生操作中失败、丢失写回执，以及让核对的 GET 失败。最后重开 Host，检查持久待办和活动列表。

这些时序的可重复契约已接入 `npm run check`。[Host 活动与冷启动](../scripts/check-archive-activity.mjs) · [回执与原生身份](../scripts/check-archive-requests.mjs) · [资源并发与快照乱序](../scripts/check-client-operations.mjs) · [代码评审流程](code-review.md)
