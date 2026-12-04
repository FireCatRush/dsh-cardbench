# 客户端装配、状态和性能

在 [entry.js](entry.js) 及其导入的 JS、CSS 中改源码，再运行 `npm run build` 生成 DSH 加载的 `client.js`。页面层级、主题与键盘交互见[视图规则](views/AGENTS.md)。

## 装配和状态

- DSH 加载器调用 `factory(require)`，由 factory 直接返回 `{ inject, apply }`。运行时通过 `require('react')` 使用宿主的 React。
- 主面板和侧栏使用同一面板标识，各自注册、处理错误并返回清理函数。两个 slot 可独立验证。本地资料齐全时可运行 `node .dev_content/scripts/client-smoke.mjs`。
- [controller.js](controller.js) 管理导航、草稿与修订号，[transport.js](transport.js) 负责 HTTP。草稿保存使用打开编辑器时的修订号。异步响应返回后，核对发起操作的页面和草稿，再清空输入或导航。
- 从卡片进入已有项目时，按绑定调用 `openSession`。DSH 的 `openWorkspace` 可能创建额外的空会话。

## 渲染和刷新

- 视图只订阅它展示的状态。[board-refresh.js](board-refresh.js) 在可见面板等待 Host 变更，合并在途请求，在隐藏和卸载时取消读取。旧 Host 按间隔轮询。
- [card-drag.js](card-drag.js) 和 [split-resizer.js](split-resizer.js) 用 `requestAnimationFrame` 合并指针移动反馈，在操作结束时提交位置或宽度。取消和卸载都要释放监听器、指针捕获和动画帧。
- 画布的卡片位置由 Host 保存，拖动整卡只写根坐标。缩放、平移、折叠和筛选外定位只改变本窗口的视图。画布可以合并可见线条；关联写入和撤销使用真实端点、类型和修订号。[坐标换算](canvas-camera.js) · [关联投影](network-model.js)
- 数据块按 `type` 和 `version` 从 [content.js](content.js) 的注册表选择渲染器。渲染器缺失或抛错时保留原始 JSON 展示。
