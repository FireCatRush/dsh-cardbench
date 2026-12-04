# Cardbench 架构地图

Cardbench 在 DSH 中提供白板。客户端绘制卡片、大纲和带关联线的画布，Host 保存白板数据并协调写入，DSH 管理工作区、原生会话及消息历史。[外部数据接入指南](integrations.md) · [节点操作的资源模型与 UML](resource-operations.md)

## 模块与入口

```mermaid
flowchart LR
    Views["白板、卡片详情、大纲、画布"] --> Client["客户端控制器"]
    Client --> Model["board-model 按卡索引快照"]
    Model --> Trees["按卡缓存的 buildNodeTree"]
    Trees --> Preview["子节点计数与卡片大纲"]
    Trees --> Projection["真实端点与可见祖先投影"]
    Projection --> Frames["卡片、缩进节点行与关联线"]
    Client -->|读取与写回执| Replica["board-replica 客户端副本"]
    Replica -->|读取快照或增量| Routes["Host 路由"]
    Client -->|提交修改| Routes
    Routes --> Board["board"]
    Agent["DSH Agent 工具 cardbench"] --> Board
    Producer["其他 Host 插件"] -->|cardbenchBlocks| Board
    Board --> Domain["Cardbench 存储域"]
    Domain -->|domain/changed| Changes["board-history 有界变更历史"]
    Changes -->|唤醒等待的读取| Routes
    Board --> Native["DSH 工作区与会话服务"]
    Client -->|打开已有会话| Nav["DSH 会话界面"]
    Versions["版本面板"] -->|刷新目录、准备所选安装包| Catalog["Host 正式发布目录与校验缓存"]
    Versions -->|提交目标版本与已装来源| Install["Host 版本切换"]
    Install -->|验证安装包| Catalog
    Install -->|按 profile 互斥，使用原生安装事务| Manager["DSH pluginManager"]
```

| 入口 | 职责 |
| --- | --- |
| [客户端装配](../src/client/entry.js) · [页面](../src/client/views/page.js) | DSH 提供 React、侧栏和主面板。客户端组装视图、控制器与数据块渲染器。安装包的客户端入口由 `entry.js` 构建。 |
| [控制器](../src/client/controller.js) · [传输层](../src/client/transport.js) | 视图通过控制器提交操作。控制器维护面板状态，通过 HTTP 读取白板、提交写入和启动讨论。 |
| [Host 装配](../src/host/index.js) · [board](../src/host/board.js) · [Agent 工具](../src/host/agent.js) | Cordis 打开一次存储域。HTTP 路由、可选的 Agent 工具和插件服务共用同一 board 实例及其写入队列。 |
| [HTTP 路由](../src/host/routes.js) · [共享协议](../src/shared/protocol.js) | `cards` 默认返回完整快照，也支持按游标读取位置与关联的变更。`latest-turn` 按卡和节点读取最近一轮问答，`dispatch` 处理白板操作，`discuss` 编排讨论。 |
| [Host 数据块服务](../src/host/blocks.js) · [客户端渲染器](../src/client/content.js) | 其他插件可通过 `cardbenchBlocks` 插入或替换数据块，通过 `cardbenchRenderers` 按类型和版本注册视图。没有匹配的渲染器时，详情展示原始数据。 |
| [正式发布来源](../src/host/release-sources.js) · [安装包缓存](../src/host/releases.js) · [版本切换](../src/host/release-install.js) | Host 按选定标签复核附件，接受镜像提供且与官方摘要相符的字节，在 `DSH_HOME/cardbench/releases` 缓存已校验的包。多个窗口可共享下载。同一宿主的每个 profile 同时只接受一次白板发起的安装；Host 核对已装版本、来源和降级确认后，通过 DSH 鉴权和原生管理器提交。插件热重载后，在途安装继续占用该 profile，直到原生调用结束。 |

在仓库根目录运行 `npm ci` 和 `npm run architecture`，打开生成的 `dist/architecture/index.html` 可查看一个文件直接导入了哪些模块，以及哪些模块直接导入它。图谱从客户端和 Host 两个入口追踪静态导入，上图另标出了运行时的 HTTP 和 DSH 服务调用。[依赖图生成器](../scripts/architecture.mjs)

## 持久化与数据归属

白板数据保存在 DSH 的 `cardbench` 存储域，默认目录为 `$DSH_HOME/storages/cardbench/`。外部插件通过服务或 HTTP 修改记录，由 Host 执行修订检查和跨表更新。[存储域定义](../src/host/records.js) · [接入指南](integrations.md)

| 表 | 保存的内容 |
| --- | --- |
| `cards` | 根节点标题、正文、分组、数据块、项目路径、整卡归档状态及开聊进度。 |
| `threads` | 卡内节点的标题、父节点、可选的原生会话绑定，以及节点的归档状态和归属。卡根也可以有一条同 ID 记录。 |
| `groups` | 分组名称、稳定 ID、修订号和删除标记。卡片以 `groupId` 引用分组，改名可立即反映在活动卡和归档卡上。未设置该字段的卡按 `kind` 解析，显式置空或引用已删除分组的卡显示为未分组。 |
| `positions` · `edges` | 画布用前者保存根卡的位置与层叠顺序，用后者保存节点之间的有向或无向关联。位置和边各自维护修订号，解除的边保留删除标记。 |
| `deletions` · `retired` | 前者保存已确认且尚未完成的永久删除计划，后者保存身份及操作收据的摘要，供重复请求核对。 |

首次开聊时，Host 创建或复用项目目录并向 DSH 登记工作区。默认目录为 `$DSH_HOME/cardbench/projects/<卡片ID>/`，同卡各分支共享项目文件。原生会话历史由 DSH 保存在 `$DSH_HOME/sessions/`，节点的最近一轮问答按需从原生事件读取。[工作区登记](../src/host/discussions.js) · [问答读取](../src/host/turn-history.js)

## 卡片、节点与关联

每张卡是一棵树，根节点的 `nodeId` 等于 `card.id`。子节点的 `thread.id` 是稳定身份，`cardId` 指明所属卡，`parentThreadId` 决定大纲层级，`sessionId` 绑定 DSH 讨论。大纲、关系图和删除预览使用共享树模型，从父子关系生成路径和后代集合。[节点树](../src/shared/node-tree.js)

网格、并排、大纲和画布共用按卡索引。索引从 Host 快照派生根卡、节点列表、绑定的讨论和大纲树。卡片对象及该卡节点数组共同决定缓存是否可复用。完整快照读回后，客户端复用未改动的记录和数组。读取途中收到的写入回执按修订合并，已确认删除的记录在这次读取中继续缺席。[按卡索引](../src/client/board-model.js) · [快照合并](../src/client/board-read.js)

网格与并排卡片显示直接活动子节点数量，卡片大纲保留完整的父子路径和归档信息。详情在「卡片概览」与「节点大纲」间切换时保留选择和未提交表单。画布用 `{cardId,nodeId}` 指定大纲行，详情在画布上方打开。返回同一节点时保留原视野；在大纲中选了另一个节点可直接定位新端点。旧会话恢复到关系图时会进入活动画布。

关联的两个端点都使用 `{cardId, nodeId}`，可以指向卡根或子节点。有向边从 `a` 指向 `b`。反向边有独立的身份和修订号，两条同时存在时共用一条双箭头线。无向边按端点对确定身份，交换端点仍对应同一条记录。Host 在两张卡的写锁内检查类型，确保一对端点的活动连接只用一种类型。跨卡关联和有向环均受支持。[画布写入](../src/host/canvas.js)

关系图把隐藏端点映射到可见祖先。两端落在同一折叠节点的关联汇入该节点的计数和列表。展开、折叠或缩放只改变显示，解除操作始终针对真实端点和具体的关联类型。[关系图投影](../src/client/network-model.js)

画布从 Host 读取手动保存的根坐标，按可见树计算节点行高、缩进和端口坐标。未摆放的卡在各自列内避开已摆放的卡和展开的分支。绘图时按当前可见端点聚合同卡及跨卡关系，生成线条、箭头和隐藏计数。分组、搜索、折叠、接线草稿和视野属于当前窗口。拖卡和接线按动画帧绘制预览，放手提交一次位置，选完两个端口提交一次关联。位置写入携带起始修订，冲突时 Host 返回当前坐标和修订。[画布](../src/client/views/free-canvas.js) · [节点和连线布局](../src/client/canvas-frames.js) · [关联操作](../src/client/views/canvas-relations.js)

活动画布中，20 张以内的可见根卡直接挂载。大板根据视口与预留边界挑选根卡，并保留当前交互所需的卡。整板的节点身份、路径和连线几何持续可用，穿过视口的线仍可绘制。「查找卡片或节点」检索完整节点图，定位后把键盘焦点移交给目标；已选的接线起点以节点身份保留。手柄和按钮优先处理直接命中，端口可利用周边空白扩大热区。预览和提交使用同一组候选，候选重叠时由用户按路径选择。[节点查找](../src/client/views/canvas-finder.js) · [端口命中](../src/client/canvas-port-hit.js)


## 从节点进入讨论

新增节点时，Host 先保存草稿。首次从节点开聊时，Host 沿父链寻找最近的已绑定祖先作为分叉来源，找不到时创建新会话。开始讨论和继续已有讨论走以下两条路径。[讨论编排](../src/host/discussions.js) · [原生会话启动](../src/host/session-start.js)

```mermaid
sequenceDiagram
    actor U as 用户
    participant C as 客户端
    participant H as Cardbench Host
    participant B as 白板存储
    participant D as DSH
    U->>C: 从活动节点进入讨论
    alt 已绑定活动会话
        C->>D: 打开已有 sessionId
    else 发送首句
        C->>H: POST /api/cardbench/discuss
        H->>D: 创建或复用卡片工作区
        H->>B: 保存开聊意图及首句请求 ID
        H->>D: 创建会话或从祖先会话分叉
        D-->>H: sessionId
        H->>B: 保存分配结果和节点绑定
        H->>D: 用原请求 ID 将首句入队
        D-->>H: 已接纳首句
        H->>B: 核实持久化后清除开聊意图
        H-->>C: 返回卡片、节点和 sessionId
        alt 回执仍对应发起讨论的卡片、页签和节点
            C->>D: 打开新会话
        else 用户已经切换视图或选中了其他节点
            C-->>U: 提示讨论已开始，提供打开会话的入口
        end
    end
```

会话分配、绑定和发送首句横跨两套存储。Host 将进度保存在卡片的 `pendingDiscussion` 中。恢复时沿用已知的会话与请求 ID。公开响应提供面板恢复操作所需的信息，完整首句和内部日志字段保存在 Host。[开聊记录的存储与公开视图](../src/host/discussion-journal.js)

## 写入、归档与永久删除

### 并发写入

Host 按所属卡串行处理修改节点、讨论和归档等操作。跨卡连线按固定次序取得两张卡的锁。更新正文使用 `card.rev`，移动卡片使用 `position.rev`。客户端另行登记当前动作占用的资源，用户等待一张卡的回执时仍可操作其他卡。[Host 队列](../src/host/board.js) · [面板资源](../src/client/operations.js)

Host 监听持久化完成的存储事件。每个实例最多保留 256 次变更，编码后合计不超过 64 KiB。位置和关联按公开字段写入历史。其他表变动、无法识别的事件或过期游标会触发完整快照。读游标同时标识实例、存储变更和归档活动。[变更历史](../src/host/board-history.js) · [读取协议](integrations.md)

可见窗口使用游标等待读取，由副本模块协调完整快照、增量及在途写回执。旧 Host 可沿用整板读取，未声明等待能力时客户端定时轮询。隐藏或卸载面板会取消等待，窗口恢复可见或网络重连时会主动读回完整快照。[白板刷新](../src/client/board-refresh.js) · [客户端副本](../src/client/board-replica.js)


### 归档与恢复

整卡或单个节点都可以归档。Host 根据本次原生调用触发的 DSH 事件记录会话归档归属，恢复时仅自动恢复相应归属的会话。快照的 `archiveOperations` 表示当前 Host 已接纳、仍在排队或执行的归档和恢复操作，卡或节点的 `pendingAction` 则随数据持久化。面板丢失回执时先读取状态，再决定是否提示用户继续。单独恢复原生会话时还要按绑定查询 `nativeArchiveStatus`。[归档实现](../src/host/archive.js) · [资源模型与归档时序图](resource-operations.md)

### 永久删除

Host 根据当前节点、关联及会话生成预览，确认令牌与预览范围绑定。单删非根节点会将直接子节点移到原父节点下。单删根节点会把直接子节点提升为独立卡片，保留其项目路径和会话绑定。其余节点之间的关联随端点迁移，有向和无向记录都保留原类型。删除整棵子树则包括全部后代。

执行时先核验并删除目标独占的原生会话，再应用白板记录变更。共享会话和项目文件保留。已确认的未完成计划可凭原令牌继续，影响范围改变时需要重新预览。[删除计划](../src/host/node-delete-plan.js) · [执行与收据](../src/host/node-delete.js) · [原生会话删除](../src/host/session-delete.js)
