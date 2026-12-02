# 插件边界、协议和资源

Cardbench 在 DSH 面板里展示白板，用原生会话承载讨论和分叉。模型、调度和后台作业使用宿主的 `ctx.llm`、`ctx.schedule`、`ctx.jobs`。模型凭据由宿主管理，外部数据源的凭据由生产者管理。

## 运行时边界

- [Host](host/AGENTS.md) 使用 Node 内置模块、仓库源码和 DSH 注入的服务。包内的 Host 可在没有开发依赖的环境加载。
- [客户端](client/AGENTS.md) 在 DSH 面板内使用宿主的 React 和现有控件，保持客户端单文件交付，不引入第三方 UI 库、iframe 或独立服务。具体交互见[视图规则](client/views/AGENTS.md)。
- [共享协议](shared/protocol.js) 定义动作、路由、错误码和公共常量。调整协议时同时核对 Host、客户端、外部生产者和旧记录的读取路径。

## 资源与打包

- DSH 插件页使用 [中文](locale/zh.json)和[英文](locale/en.json)资源。白板文案在 [client/labels.js](client/labels.js)，同一键提供中英文。
- [Cordis patch](cordis.patch.yml) 通过 `insert` 注册插件。[package.json](../package.json) 的 `exports` 和 `files` 决定 Host、共享模块、客户端单文件、图标和语言包的交付路径。改入口或资源时，用 `npm pack --dry-run --json` 核对实际清单。
- DSH 可能缓存同名 tgz。验证更新时使用独立 profile，保留每个构建的文件名，核对安装后的版本及文件。
