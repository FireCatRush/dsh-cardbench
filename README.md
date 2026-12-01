# Cardbench · DSH 便签白板

> 一块挂在 DeepSeek Harness 里的便签白板：想到什么随手贴一张，扫一眼知道板上有什么，没用了撕掉。

Cardbench 是一个 DSH 插件。可以在白板上整理卡片，在想法树里把一张卡片拆成多个方向，选中其中一个节点就能打开它的 Agent 会话。

## 功能

- **贴**：底部常驻输入框，`Enter` 贴上，`Shift+Enter` 换行；首行是标题，余下是正文
- **看**：顶栏切换白板和想法树，也能打开归档箱。白板支持搜索、网格预览和并排阅读。并排时主窗显示卡片正文、项目和讨论，窄屏将侧列收成横向卡片带
- **排**：拖动卡片手柄调整顺序，或聚焦手柄后用方向键移动。默认按最近更新排列。布局、分隔条宽度和手动顺序由当前浏览器保存
- **贴代码**：正文支持用三个反引号围住的代码块，保留缩进和换行。网格显示预览，详情可查看完整代码
- **接数据**：详情里点「插入数据」可以粘贴任意 JSON。其他插件、Agent 和已获 DSH 授权的程序也能将带类型、版本与来源的数据贴进卡片，或原位更新它
- **想法树**：把卡片作为根，逐层添加子想法。可以先写完整棵树，只在准备讨论的节点上发送第一条消息。同一张卡下的会话共用一个 DSH 工作区
- **回看问答**：在节点详情展开「查看原文」，可读本分支最近一轮发送给 Agent 的文本、最后一条有正文的回答和结束状态。已归档的讨论也能回看
- **聊**：第一次讨论会把便签**升级成项目**（独立文件夹 + DSH 工作区 + 会话）；之后每条讨论都是一个原生会话，首条消息自动带卡片上下文
- **管讨论**：从某条讨论分叉（继承上下文）、重命名，或单独归档讨论。已有会话的节点会同步归档自己的 DSH 会话，其他分支可以继续用；未开聊的节点只归档草稿
- **归档箱**：撕掉卡片会将它的关联会话一并归档到 DSH。恢复卡片时，只恢复随它归档的原生会话，保留讨论在抽屉里的单独归档状态
- **找**：`/` 聚焦搜索，按标题/正文/类型过滤；`N` 直接开始贴
- **类型**：想法 / 提醒 / 参考，三档语义色
- **双语 + 明暗**：中文、English；跟随宿主明暗主题；窄屏自动单列
- **Agent 可读写**：内置 `cardbench` 工具提供卡片读写、归档、恢复，以及 `insertBlock` 和 `replaceBlock` 两种数据操作

## 安装

要求 **DSH ≥ 0.2.2-rc.5 且 < 0.3.0**（见 `package.json` 的 `engines.dsh`）。

**方式 A：插件管理页**
打开「插件 → 添加插件 → 安装第三方插件」，将本仓库根目录的绝对路径填入「包名或地址」，然后点击安装。

**方式 B：CLI**

```powershell
dsh plugin --profile <profile-name> add "<path-to-this-repo>"
```

安装后按提示启用或重启 DSH，再从左栏打开「白板」。本地目录安装会链接到仓库。修改客户端源码后运行 `npm run build` 并重启测试实例。npm 包包含可读的 Host 源码、共享协议、客户端单文件和插件资源。

要按版本测试升级，可在仓库运行 `npm pack`。关闭该测试实例，在**安装时的同一个 profile** 对新版压缩包再次执行 `add`，然后重新启动。以 Web profile 为例：

```powershell
dsh plugin --profile web add "D:\packages\dsh-cardbench-0.0.7.tgz"
dsh plugin --profile web list --depth 0 --json
```

发布改动时提升 `package.json` 版本，保留 `npm pack` 生成的带版本文件名。rc.5 和 alpha.3 的实测中，覆盖同路径、同版本的 tgz 后再次 `add` 显示成功，实际安装内容仍是旧版。

卸载时，在「插件」的已安装列表选择 Cardbench，或对安装时的同一 profile 执行 `dsh plugin --profile <profile-name> remove dsh-cardbench`。插件关联的卡片、原生会话和项目文件会保留。若要一并收起原生讨论，可先在白板中归档对应卡片。

## 使用

| 操作 | 快捷方式 |
|---|---|
| 贴一张 | `N` 或点输入框，`Enter` 贴上 |
| 换行 | `Shift+Enter` |
| 打开卡片 | 网格中点便签打开抽屉；并排视图中点侧列卡片切换主窗 |
| 拆分想法 | 在卡片详情点「查看想法树」，或从顶部「想法树」选择根卡片。选中节点后点「新增子想法」 |
| 从节点开聊 | 点「开始讨论」发送第一条消息。已开聊的节点点「继续讨论」，直接回到原生会话 |
| 回看最近一轮 | 在已开聊节点展开「查看原文」，点「刷新原文」可取得新的会话记录。分叉只显示该分支自己开始的轮次 |
| 调整卡片顺序 | 拖动手柄，Esc 取消；聚焦手柄后用方向键移动一项，Home / End 移到首尾。搜索时只调整命中的卡片 |
| 调整并排宽度 | 拖动两窗中间的分隔条，或聚焦分隔条后用左右键调整；双击恢复默认比例 |
| 编辑 | 抽屉里点「编辑」；保存 `Ctrl/Cmd+Enter`，取消 `Esc` |
| 开始讨论 | 抽屉底部输入第一句 → `Enter`；首次会把便签升级成项目 |
| 分叉 / 重命名 / 归档讨论 | 讨论行右侧按钮；分叉时底部出现「从「…」分叉」 |
| 撕掉 / 撤销 | 在卡片或抽屉里点「撕掉」；有关联讨论时按钮显示「归档便签和会话」。5 秒内可点「撤销」 |
| 找回卡片 | 打开白板「归档箱」，可搜索便签并点「恢复」 |
| 搜索 | `/` |

例如，先在 A 下添加 Aa 和 Ab，再在 Aa 下添加 Aa1。如果 A 已经聊过而 Aa 还是草稿，Aa1 第一次讨论会从 A 的会话分叉，首条消息会附上 A → Aa → Aa1 的路径。之后即使 Aa 也开始讨论，Aa1 仍然打开自己原来的会话。已有卡片讨论和分叉也能在树上找到。刷新或从原生会话返回白板时，想法树会记住该卡片上次选中的节点。

撕掉卡片时，若某条会话还有工作在运行，白板会显示受影响的讨论。等工作结束后点重试即可；刷新或重启后也可以继续。项目文件和工作区会保留，因此 DSH 左栏仍可能显示工作区名称。在 DSH 直接新建的会话按原状态保留。DSH 原生归档会取消会话置顶，恢复后可按需重新置顶。

卡片详情的「打开项目会话」会打开已绑定的活动会话，优先选根节点，其次选从抽屉独立发起的讨论，再选其他分支。旧版「打开项目」可能让 DSH 在同一工作区打开一条空白会话；没有绑定到卡片的会话可在 DSH 左栏单独管理。

旧版本已撕掉的卡片也会出现在归档箱里。恢复这些卡片时，已有会话沿用原先在 DSH 中的归档状态。

如果归档的是 DSH 当前选中的会话，白板会在宿主更新选择后重新显示。操作期间主动切换页面或窗口会取消这次返回。开聊被中断时，卡片详情和想法树会显示恢复入口。若 DSH 没有确认原生分叉的结果，需要先在原生会话列表核对，再点「结束本次尝试」。

## 接入自己的数据

每块数据由卡片内唯一的 `id`、`type`、正整数 `version` 和任意 JSON 值 `data` 组成。`source` 可选，使用时要填 `provider`。可附上外部记录 ID、来源名称和 HTTP(S) 链接。旧卡的正文继续独立保存。以下是构建系统把已有报告贴到卡片的请求体：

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

| 接入方 | 写入与读取 |
|---|---|
| DSH Host 插件 | 注入 Cordis 服务 `cardbenchBlocks`，调用 `getCard(id)`、`insertBlock({ id, block })` 或 `replaceBlock({ id, block, ifRev })`。这里的 `id` 是目标卡片 ID。操作均返回 Promise |
| 已授权的 HTTP 客户端 | 将上述 JSON POST 到 `/api/cardbench/dispatch`。读取用 `GET /api/cardbench/cards`；可用响应的 `ETag` 配合 `If-None-Match`，未变化时返回 304 |
| DSH Agent | 调用 `cardbench({ action: 'insertBlock', id, block })`，或用 `action: 'replaceBlock'` 并带上 `ifRev`。读取单卡用 `action: 'get'` |
| 手动粘贴 | 在活动卡片详情点「插入数据」，填写类型并粘贴 JSON。界面生成块 ID，保存为该类型的第 1 版 |

用同一个块 ID 重试同一次插入不会产生副本。改已有数据用 `replaceBlock`，HTTP 请求把 `ifRev` 放在与 `verb` 同一层，值取读取到的卡片 `rev`。遇到修订冲突时先重读，再决定如何合并。归档期间已有数据可读。

生产者负责从自己的文件、设备、HTTP API、Webhook 或 DSH 作业取数，并管理凭据与采样频率。一个块最多 64 KiB，一张卡最多 128 个块，块总计最多 1 MiB。高频数据可以在来源端保留历史，在白板上定期替换一个有界快照或发布报告链接。

客户端插件可注入 `cardbenchRenderers` 注册自己的呈现方式。例如在已注入服务的客户端 `apply(ctx)` 中，`React` 由宿主提供：

```js
ctx.effect(() => ctx.cardbenchRenderers.register('ci.build', 1, ({ block }) =>
  React.createElement('span', null, block.data.completed + ' / ' + block.data.total)
))
```

渲染器按类型与版本匹配，收到 `{ block, preview }`。未安装对应插件、插件被卸载或组件渲染失败时，白板仍可展示原始 JSON。升级渲染器时可以同时保留多个版本。

## 数据存在哪

- `$DSH_HOME/storages/cardbench/cards/` 保存卡片，旁边的 `threads/` 保存讨论、节点和会话关联。备份白板数据时请保留整个 `storages/cardbench/` 目录。会话记录与工作区文件由 DSH 分别管理
- 跨重启、跨浏览器保留；卸载插件后数据仍在
- **损坏时 fail-closed**：插件停止读写并在面板上显示原因

## 限制（v0 故意不做）

- 节点摘要、任务进度、定时执行和多白板留待后续版本
- 内置正文支持文字与围栏代码，数据块支持 JSON；尚无二进制附件上传或多人协同编辑
- 可见白板每 15 秒检查一次数据修订，切回窗口也会检查，可点「刷新白板」立即获取。当前没有系统级桌面通知
- **没有删除**：讨论和卡片只有归档/恢复；项目只注册不解除
- Agent 工具只覆盖卡片读写，还不能由 Agent 发起讨论或建项目

## 兼容性

- 宿主：Windows 上的 DSH Web `0.2.2-rc.5`、`0.2.3-alpha.3`，使用真实 CLI 与 Chromium 验证
- 客户端：单文件可读 bundle，运行时只 `require('react')`。esbuild 仅用于开发时打包
- 只能使用宿主主题 token（`--dsw-alias-*`），不写死颜色

## 开发

产品源码在 `src/`：

| 路径 | 内容 |
|---|---|
| `src/host/board.js` | `createBoard(ctx, domain)` 提供卡片与讨论操作。HTTP 与 Agent 共用此接口；记录校验、讨论、归档各有独立模块 |
| `src/client/entry.js`、`controller.js`、`views/` | 组装插件、保存面板状态、渲染卡片列表和详情 |
| `src/client/content.js` | `readNoteBlocks` 把正文转成内容块。可向 `createContentView` 提供解析器和 `BlockRenderers` 注册表扩展内容展示 |
| `src/client/board-order.js`、`card-drag.js`、`split-resizer.js` | 排序规则、指针手势与可调分栏 |
| `src/client/client.js` | 交付给 DSH 加载的单文件产物，由 `npm run build` 生成 |
| `src/shared/protocol.js` | 类型 / 动作 / 错误码 / 路径常量 |
| `src/locale/{zh,en}.json` | 插件页标题与描述 |
| `src/cordis.patch.yml` · `src/icon.svg` | 插件行与图标 |

仓库根的 `package.json` 是插件清单（`exports` 指到 `src/`），`scripts/check.mjs` 是仓库自检。

研究、需求、ADR、开发日志、踩坑、验证脚本和隔离实例都在本地 `.dev_content/`，**当前不入库**（还在 MVP 验证阶段，等有正式测试再决定怎么纳入）。

```powershell
npm ci                                                    # 首次开发安装锁定的构建工具
npm run build                                             # 客户端有改动时重新生成产物
npm run check                                             # UTF-8/BOM + 语法 + JSON + 文档链接
node .dev_content/scripts/client-smoke.mjs                # 客户端契约 smoke
node .dev_content/turn-history-e2e/verify.mjs             # 隔离 DSH 与 Chromium 端到端检查
```

## 许可

尚未选择许可证（`package.json` 标记 `UNLICENSED`）。在确定之前请勿再分发。
