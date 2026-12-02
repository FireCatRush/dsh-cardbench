# Cardbench 架构地图

## 浏览源码依赖

在仓库根目录首次运行 `npm ci`，再运行 `npm run architecture`。用浏览器打开 `dist/architecture/index.html`，选择一个文件查看它直接导入了什么，以及改动它会影响哪些直接调用方。修改源码后重新运行命令即可更新地图。

地图从客户端源码入口和 Host 入口读取 esbuild 的静态导入记录，包括参与构建的样式。DSH 通过 Cordis 注入的服务、浏览器发出的 HTTP 请求和 UI 事件需要结合下面的运行路径阅读。[esbuild 构建元数据](https://esbuild.github.io/api/#metafile)

如果以后要在 PR 中强制执行分层，可以用 dependency-cruiser 把“shared 不能导入 client 或 host”等约束写成规则，让违规导入直接定位到文件。逐行检查可交给 SonarQube for IDE；并发编辑、归档归属和开聊重试仍需要按实际操作复验。[dependency-cruiser](https://github.com/sverweij/dependency-cruiser) · [SonarQube for IDE](https://docs.sonarsource.com/sonarqube-for-intellij/using/investigating-issues)

## 代码从哪里读

```mermaid
flowchart LR
    Views["白板、详情、想法树"] --> UI["Client 控制器"]
    UI -->|HTTP| Routes["Fetch 路由"]
    Agent["Agent 工具"] --> Board["Host 的 board"]
    Producer["其他 DSH 插件"] -->|cardbenchBlocks| Board
    Routes --> Board
    Board -->|卡片与绑定| Store["cards / threads"]
    Board -->|开聊、归档、历史| Native["DSH 工作区与会话服务"]
    UI -->|打开已绑定会话| Nav["DSH 会话界面"]
```

| 想追的问题 | 源码入口 | 边界 |
| --- | --- | --- |
| DSH 怎样装配白板？ | [客户端装配](../src/client/entry.js) · [Host 装配](../src/host/index.js) | DSH 为客户端提供 React、侧栏和面板。Host 打开一次存储域，让 HTTP、Agent 工具和其他插件共用一个 board 实例。 |
| 卡片怎样读写？ | [客户端控制器](../src/client/controller.js) · [传输层](../src/client/transport.js) · [路由](../src/host/routes.js) · [board](../src/host/board.js) | 视图提交意图，Host 校验修订号。会话启动、节点和整卡归档等操作按卡排队。 |
| 想法怎样成为会话？ | [树关系](../src/host/tree.js) · [会话编排](../src/host/discussions.js) · [分配和投递](../src/host/session-start.js) | 子想法可先作为草稿。首次开聊使用本卡工作区，在最近有会话的祖先处分叉；没有这样的祖先时创建会话。 |
| 外部数据怎样出现在白板？ | [Host 数据块](../src/host/blocks.js) · [客户端渲染器](../src/client/content.js) · [接入指南](integrations.md) | 生产者按固定块 ID 插入或替换快照。详情按类型与版本选渲染器，未知类型可查看原始数据。 |
| 会话归档后谁负责恢复？ | [归档归属](../src/host/archive.js) · [原生归档订阅](../src/client/entry.js) | DSH 保存原生会话的归档状态。Cardbench 记录哪些归档由整卡或节点触发，以便恢复时保留先前单独归档的会话。 |

## 从想法节点进入讨论

下面是从代码追踪的正常交互路径。为便于看清归属，图中省略了故障恢复分支。分配原生 ID、保存绑定和首句入队跨越两个存储系统，Host 会把中间进度写入卡片，重试时沿用已知 ID。[恢复日志](../src/host/discussion-journal.js)

```mermaid
sequenceDiagram
    actor U as 用户
    participant V as 想法树与控制器
    participant H as Cardbench Host
    participant B as cards 与 threads
    participant D as DSH 工作区与会话
    U->>V: 点击活动节点
    alt 已绑定活动会话，点继续讨论
        V->>D: uiWorkspace.openSession(sessionId)
    else 未绑定，输入首句并点开始讨论
        V->>H: POST /api/cardbench/discuss
        H->>B: 读取卡片与祖先节点
        H->>D: 登记或复用本卡工作区
        H->>B: 保存开聊意图
        H->>D: create 或 fork 最近已绑定的祖先
        D-->>H: 原生 sessionId
        H->>B: 记录分配结果并绑定节点
        H->>D: 使用持久化的 requestId 投递首句
        H->>B: 确认持久化后清除开聊意图
        H-->>V: 卡片、节点、sessionId
        V->>D: 用户仍在当前节点时打开会话
    end
```

## 数据实际落在哪里

| 数据 | 归属与位置 |
| --- | --- |
| 卡片正文、附加数据块、归档归属、开聊恢复进度 | Cardbench 的 `cards` 表，位于 `$DSH_HOME/storages/cardbench/`。 |
| 想法之间的父子关系、草稿、原生会话绑定 | 同一存储域的 `threads` 表。子节点通过 `parentThreadId` 连到逻辑父节点，通过 `sessionId` 指向自己的原生会话。 |
| 项目文件 | 默认在首次开聊时创建 `$DSH_HOME/cardbench/projects/<卡片ID>/`。同卡的多个分支共享该目录。DSH 负责工作区登记。 |
| 消息和原生会话事件 | DSH 管理 `$DSH_HOME/sessions/`。白板通过宿主读取最近一轮问答。[历史读取](../src/host/turn-history.js) |
| 网格或并排、卡片顺序、分隔条宽度 | 当前浏览器的 `localStorage`。标签页内的导航、节点选择及详情开聊重试信息使用 `sessionStorage`。 |

## 架构评审 · 2026-12-02

评审基线为 `6e16de8`。从两个入口可达 38 个源码及样式文件（Client 23、Host 13、shared 2），有 79 条去重的内部导入边，循环组为 0。跨层导入全部指向 shared。这个结构适合继续按业务职责拆分；当前更值得先修的是跨窗口和跨存储的状态一致性。

以下行为在本地隔离夹具中观察到，仍待修复。P1 表示正常操作会静默覆盖已有数据，P2 表示特定输入、重试或入口会偏离界面承诺。容量实验单独列出。

| 优先级 | 怎样触发，实际结果 | 建议与验收条件 |
| --- | --- | --- |
| P1 · 编辑冲突 | A 打开 rev 1 只改标题，B 更新正文得到 rev 2。A 的白板后台刷新后，保存旧草稿时带上 rev 2。Host 正常接受请求并把 B 的正文覆盖掉。[保存草稿](../src/client/controller.js) | 打开编辑器时记录基准修订号。冲突应保留本地输入和远端内容，让用户有机会合并。用双窗口编辑和外部数据块更新两种情况验证。 |
| P2 · 开聊回执 | 会话已绑定，首句被 DSH 拒收，第一次错误回执又丢失。同一 `operationId` 重试时返回已有会话 ID，日志却仍处于 `rejected`。客户端据成功响应清除草稿。[请求重放](../src/host/discussions.js) · [投递阶段](../src/host/session-start.js) | 重放时先判断同一个操作是否还有未完成日志。保留显式恢复入口，验证原会话 ID 不变且首句最终只被接纳一次。 |
| P2 · 长笔记 | 粘贴 201 个 ASCII 字符的标题和 4003 个字符的正文，提交时分别截到 200 和 4000。成功后清空草稿，末尾内容消失。[文本提交](../src/client/controller.js) · [协议上限](../src/shared/protocol.js) | 在提交前指出超限的字段，保留全文供用户缩短。新建和编辑都应验证边界以及含 emoji 的输入。 |
| P2 · 归档可写 | UI 将归档卡显示为只读，数据块写入也检查归档状态；HTTP 或 Agent 更新正文时只要带上最新修订号，Host 仍接受修改。[卡片写入](../src/host/board.js) · [数据块写入](../src/host/blocks.js) | 在 Host 的正文更新回调中统一应用可写条件。验证已归档及归档进行中的卡片，失败时保留原文和修订号。 |

**接入实时曲线前要看刷新粒度。** 通过实际的卡片读路由运行内存实验，100 张卡各放 2048 个数值。数据未变时带 ETag 返回 304；替换一张卡的一个读数后，下次读取返回全部 100 张卡，未压缩 JSON 响应为 970165 字节。这测量的是响应体积。桌面渲染耗时和网络传输耗时需要另行测量。接入高频数据时可先给可见卡片单独刷新数据块，保留整板读取作为首次加载和恢复路径。[路由与 ETag](../src/host/routes.js) · [快照](../src/host/board.js) · [客户端刷新](../src/client/board-refresh.js)

**重构顺序。** 先把草稿冲突和开聊重放的失败路径写入随仓库运行的回归测试。下一次改编辑器时，可从控制器提取草稿的基准版本、内容和保存状态。会话分叉和归档继续共用 Host 的每卡操作队列，拆模块时保留这条并发边界。外部展示沿用已有的块生产者与渲染器接口。
