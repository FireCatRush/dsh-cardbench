# 插件源码、协议和资源

本目录与子目录沿用[仓库规则](../AGENTS.md)。宿主逻辑见 [host](host/AGENTS.md)，界面与交互见 [client](client/AGENTS.md)。

## DSH 插件边界

- Cardbench 通过 Cordis Host 和 DSH 客户端扩展白板。复用原生会话承载讨论和分叉。需要模型、定时或后台作业时，使用宿主的 `ctx.llm`、`ctx.schedule`、`ctx.jobs`。
- 模型凭据由宿主管理，外部数据源凭据由生产者管理。卡片只保存展示所需的数据或来源链接。
- Host 运行时只用 Node 内置模块、仓库源码和已注入的服务。客户端使用宿主提供的 React。在 DSH 面板内实现交互，不引入第三方 UI 库、iframe 或独立服务。

## 共享协议和资源

- [shared/protocol.js](shared/protocol.js) 定义动作、路由、错误码及公共常量。变更公开动作时同时核对 Host 的适配入口、客户端调用者和旧卡片的读取路径。
- [locale/zh.json](locale/zh.json) 与 [locale/en.json](locale/en.json) 是插件管理页文案。白板内的交互文案在 [client/labels.js](client/labels.js)，新增键时同时补齐两种语言。
- [cordis.patch.yml](cordis.patch.yml) 用 `insert` 注册插件行。[icon.svg](icon.svg) 和语言包的导出路径以 [package.json](../package.json) 为准。

## 发布资源

包内交付可读 Host 和共享模块、编译好的客户端单文件、语言包、图标及 Cordis patch。在 `package.json` 里维护 `exports`、`files` 与实测支持的 `engines.dsh`。调整入口或资源后，用 `npm pack --dry-run --json` 对照检查。

开发快照使用根目录的 `npm run pack:beta`，把已提交的源码与客户端打进 `dist/`。保留生成的带时间和哈希的文件名，避免 DSH 的本地 tgz 缓存复用旧代码。验证升级用同一个隔离 profile，并核对安装后的版本和实际文件。
