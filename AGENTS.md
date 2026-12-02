# 在 Cardbench 仓库工作

先读 [README](README.md) 了解用户怎样在 DSH 里贴卡、添加子节点和继续讨论，然后运行 `git status` 看当前分支及已有改动。

## 按改动范围阅读

本文件适用于整个仓库。进入子目录后，沿目标文件的路径逐层阅读 `AGENTS.md`。例如，改节点树界面要读源码规则、客户端规则，再读视图规则。

| 位置 | 何时读 |
| --- | --- |
| [src](src/AGENTS.md) | 改产品源码、共享协议、翻译、图标或插件清单 |
| [src/host](src/host/AGENTS.md) | 改卡片存储、数据接入、会话绑定、归档或卸载逻辑 |
| [src/client](src/client/AGENTS.md) | 改客户端装配、状态、刷新、拖动或渲染性能 |
| [src/client/views](src/client/views/AGENTS.md) | 改页面、卡片、节点树、表单或键盘交互 |

仓库根目录可以直接安装为 DSH 插件。产品代码放在 `src/`，仓库自检放在 `scripts/`。README 面向用户，接口细节随对应的集成文档维护。文本文件统一使用 UTF-8 无 BOM。

跨层评审先看[架构地图](docs/architecture.md)。运行 `npm run architecture` 可以浏览当前源码的模块依赖，再沿文档中的开聊和存储路径核对宿主行为。

## 开发和验证

1. 从最新的 `main` 建主题分支，如 `feat/idea-tree` 或 `fix/session-archive`。一次完成一个能单独验证的改动。
2. 使用 Node.js 22 或更高版本。首次构建运行 `npm ci`。客户端输入文件有改动时，运行 `npm run build` 并把生成的单文件一并提交。
3. 提交前运行 `npm run check`。它检查编码、语法、JSON、文档链接，以及数据块、归档和会话导航的契约。涉及打包时运行 `npm pack --dry-run --json` 核对清单。
4. 验收宿主行为用独立的 `DSH_HOME` 和测试 profile。在隔离实例验证 UI 时实际操作受影响的流程。实验数据只随对应的实例使用，保留日常桌面 profile 和已有测试数据。
5. 用 `<type>: <summary>` 提交已验证的小步。合回前确认工作区干净。源码清单与锁文件使用相同的基础版本，日常功能和修复沿用该版本。交付开发快照时运行 `npm run pack:beta`，包版本带有 `-beta`、HEAD 的提交时间（UTC）和短哈希。用户决定发布正式版时，使用 `npm pack` 生成安装包，并给同一提交打 `v<版本>` 标签。
6. 推送后核对远端 `main`，已合入且没有开放 PR 的主题分支可以清理。交接时附上验证命令和结果，标明未验证的部分。

## 有本地开发资料时

`.dev_content/` 保存本机研究、测试脚本、日志和隔离数据，整目录由 Git 忽略。新克隆可直接使用上面的仓库命令。已有本地资料的工作区沿用以下交接方式。

- 开工先读 `.dev_content/README.md`、`docs/04-log.md` 最新一条、`docs/05-pitfalls.md` 各条记录。此处的 `docs/` 与 `research/` 均相对于 `.dev_content/`。
- 需求调整先记入 `docs/02-requirements.md`。架构改变时在 `docs/03-plan.md` 的 ADR 写清原方案、变更原因和证据。DSH API 的实测结论在 `research/`。
- 按改动选择索引里的客户端契约或隔离端到端脚本。完成后在 `docs/04-log.md` 顶部记录日期、改动、结论、证据与下一步。
- 新问题在 `docs/05-pitfalls.md` 按场景、现象、排查过程、根因、结果、规则六段记录。结果选「解决」「妥协」或「废弃」，说明代价。
