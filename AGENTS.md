# 在 Cardbench 仓库工作

先读 [README](README.md) 了解贴卡、添加节点和继续讨论的流程，再用 `git status` 确认分支与已有改动。README 面向用户，数据接入示例放在[集成指南](docs/integrations.md)。

## 按目录阅读

修改源码时，从 [src/AGENTS.md](src/AGENTS.md) 开始，沿目标目录逐层阅读。

| 改动范围 | 对应指引 |
| --- | --- |
| 插件清单、资源、共享协议 | [src](src/AGENTS.md) |
| 存储、数据块、会话和归档 | [src/host](src/host/AGENTS.md) |
| 客户端装配、状态、刷新和拖动性能 | [src/client](src/client/AGENTS.md) |
| 页面布局、表单和键盘交互 | [src/client/views](src/client/views/AGENTS.md) |

跨层改动可参考[架构地图](docs/architecture.md)。运行 `npm run architecture` 可生成当前源码的依赖图。

## 文档写给谁

README 帮用户安装和操作白板。接入指南写请求、响应和调用方需要处理的错误，架构文档和 UML 描述当前模块、数据归属与运行行为。CHANGELOG 按版本列出使用者能观察到的变化。需要随仓库保留的故障经过、根因与复验依据，按发生版本和症状记入[历史问题与排查记录](docs/maintenance/troubleshooting-history.md)。本机实验和交接日志按下方「本地开发记录」维护。

## 开发与验收

- 从最新的 `main` 建主题分支。使用 Node.js 22 或更高版本，首次运行 `npm ci`。
- 改动客户端源码后运行 `npm run build`，将生成的 `src/client/client.js` 一并提交。文本文件使用 UTF-8 无 BOM。
- 提交前运行 `npm run check`。涉及交付文件时用 `npm pack --dry-run --json` 检查包内容。
- 在 DSH 中验收时使用独立的 `DSH_HOME` 和测试 profile，实际操作受影响的流程。开发时可在该实例的插件页填入仓库绝对路径，链接当前工作区。测试数据留在对应实例中。

## 提交与发布

提交 PR 和审阅代码时，按[代码评审指南](docs/code-review.md)记录行为、架构边界、复验结果和阻塞项的处置。

用 `<type>: <summary>` 提交可独立验证的改动，合回前确认工作区干净。`package.json` 和锁文件使用相同的基础版本，日常开发沿用该版本。

- **开发快照**　运行 `npm run pack:beta`。包版本带有 `-beta`、HEAD 提交时间（UTC）和短哈希。
- **正式版**　同步 `package.json`、锁文件、变更日志及用户指南的版号。在打标签前，检查安装包 README 中的下载、文档和图片链接都指向本次发布的标签。将 `v<版本>` 标在经过验证、已合入 `main` 的提交，使用该提交上的 `npm pack` 产物。发布后核对远端标签、Release 附件的 SHA-256 和下载链接。具体操作见[正式版发布指南](docs/releasing.md)。
- **分支清理**　确认远端 `main` 已包含分支顶端提交，且没有开放 PR 使用该分支，再清理相应引用。为压缩合并的分支另行核对改动内容。

## 本地开发记录

如果工作区有 Git 忽略的 `.dev_content/`，先读其中的 `README.md`、`docs/04-log.md` 最新记录和 `docs/05-pitfalls.md`。下列路径均相对于该目录。

需求调整记入 `docs/02-requirements.md`，架构决策及依据记入 `docs/03-plan.md` 的 ADR，DSH API 实测结论放在 `research/`。按本地 README 的索引选择契约或隔离端到端测试。

完成后在 `docs/04-log.md` 顶部记录日期、改动、结论、证据和下一步。新问题在 `docs/05-pitfalls.md` 按场景、现象、排查、根因、结果和规则记录，结果注明「解决」「妥协」或「废弃」及相应代价。
