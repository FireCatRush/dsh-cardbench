# Cardbench · DSH 便签白板

> 一块挂在 DeepSeek Harness 里的便签白板：想到什么随手贴一张，扫一眼知道板上有什么，没用了撕掉。

Cardbench 是一个 DSH 插件（Host + Client 两半，不另起服务）。当前版本只做一件事：**把「贴一张便签」做到顺手、可靠**。

## 功能

- **贴**：底部常驻输入框，`Enter` 贴上，`Shift+Enter` 换行；首行是标题，余下是正文
- **看**：等宽网格，便签显示标题、正文、类型色条、相对时间；最近动过的在前
- **开**：点便签打开右侧抽屉：正文、项目信息、讨论列表
- **聊**：第一次讨论会把便签**升级成项目**（独立文件夹 + DSH 工作区 + 会话）；之后每条讨论都是一个原生会话，首条消息自动带卡片上下文
- **管讨论**：从某条讨论分叉（继承上下文）、重命名，或在卡片抽屉里单独归档讨论
- **归档箱**：撕掉卡片会将它的关联会话一并归档到 DSH。恢复卡片时，只恢复随它归档的原生会话，保留讨论在抽屉里的单独归档状态
- **找**：`/` 聚焦搜索，按标题/正文/类型过滤；`N` 直接开始贴
- **类型**：想法 / 提醒 / 参考，三档语义色
- **双语 + 明暗**：中文、English；跟随宿主明暗主题；窄屏自动单列
- **Agent 可读写**：内置 `cardbench` 工具（`list / get / create / update / archive / restore`），和 UI 共用同一份数据

## 安装

要求 **DSH ≥ 0.2.2-rc.5 且 < 0.3.0**（见 `package.json` 的 `engines.dsh`）。

**方式 A：插件管理页**
DSH → Plugins → Add plugin → 选择本仓库根目录（清单在根，源码在 `src/`）。

**方式 B：CLI**

```powershell
dsh plugin --profile <profile-name> add "<path-to-this-repo>"
```

安装后重启 DSH（或新开会话），左栏出现「白板」图标。本地目录是 `link:` 安装，**改源码后重启实例即生效**，不用重装；只有改 `package.json` 的 manifest 字段才需要重新 `add`。

## 使用

| 操作 | 快捷方式 |
|---|---|
| 贴一张 | `N` 或点输入框，`Enter` 贴上 |
| 换行 | `Shift+Enter` |
| 打开卡片 | 点便签 → 右侧抽屉（板上仍可见） |
| 编辑 | 抽屉里点「编辑」；保存 `Ctrl/Cmd+Enter`，取消 `Esc` |
| 开始讨论 | 抽屉底部输入第一句 → `Enter`；首次会把便签升级成项目 |
| 分叉 / 重命名 / 归档讨论 | 讨论行右侧按钮；分叉时底部出现「从「…」分叉」 |
| 撕掉 / 撤销 | 在卡片或抽屉里点「撕掉」；有关联讨论时按钮显示「归档便签和会话」。5 秒内可点「撤销」 |
| 找回卡片 | 打开白板「归档箱」，可搜索便签并点「恢复」 |
| 搜索 | `/` |

撕掉卡片时，若某条会话还有工作在运行，白板会显示受影响的讨论。等工作结束后点重试即可；刷新或重启后也可以继续。项目文件和工作区会保留。DSH 原生归档会取消会话置顶，恢复后可按需重新置顶。

旧版本已撕掉的卡片也会出现在归档箱里。恢复这些卡片时，已有会话沿用原先在 DSH 中的归档状态。

## 数据存在哪

- 目录：`$DSH_HOME/storages/cardbench/cards/<id>.json`（每条便签一个文件，带 `rev`）
- 跨重启、跨浏览器保留；卸载插件后数据仍在
- **损坏时 fail-closed**：插件停止读写并在面板上显示原因，绝不静默清空。备份就是拷贝上面这个目录

## 限制（v0 故意不做）

- 无任务/定时/执行、无状态列与拖拽排布、无右栏伴生视图、无追问树、无多板
- 正文是纯文本（不渲染 Markdown）、无图片/附件、无多人协作
- 无多窗口实时同步（第二个窗口需刷新）、无系统级桌面通知
- **没有删除**：讨论和卡片只有归档/恢复；项目只注册不解除
- Agent 工具只覆盖卡片读写，还不能由 Agent 发起讨论或建项目

## 兼容性

- 宿主：DSH `0.2.2-rc.5`（Windows Desktop 实测）
- 客户端：单文件可读 bundle，只 `require('react')`；无构建链、无第三方 UI 库
- 只能使用宿主主题 token（`--dsw-alias-*`），不写死颜色

## 开发

产品源码在 `src/`：

| 路径 | 内容 |
|---|---|
| `src/host/index.js` | Host 半：domain、校验、`dispatch`、两条 `/api` 路由 |
| `src/client/client.js` | Client 半：整页白板 + 左栏图标（单文件，只 `require('react')`） |
| `src/shared/protocol.js` | 类型 / 动作 / 错误码 / 路径常量 |
| `src/locale/{zh,en}.json` | 插件页标题与描述 |
| `src/cordis.patch.yml` · `src/icon.svg` | 插件行与图标 |

仓库根的 `package.json` 是插件清单（`exports` 指到 `src/`），`scripts/check.mjs` 是仓库自检。

研究、需求、ADR、开发日志、踩坑、验证脚本和隔离实例都在本地 `.dev_content/`，**当前不入库**（还在 MVP 验证阶段，等有正式测试再决定怎么纳入）。

```powershell
npm run check                                             # UTF-8/BOM + 语法 + JSON + 文档链接
node .dev_content/scripts/client-smoke.mjs                # 客户端契约 smoke
node .dev_content/scripts/verify-v0.mjs <baseUrl> <token>  # 端到端探针
```

## 许可

尚未选择许可证（`package.json` 标记 `UNLICENSED`）。在确定之前请勿再分发。
