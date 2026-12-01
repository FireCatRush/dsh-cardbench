# 客户端装配、状态和性能

在 [entry.js](entry.js) 及其导入的 JS、CSS 模块中改源码。运行 `npm run build` 生成 DSH 加载的 `client.js`。具体页面交互见 [views](views/AGENTS.md)。

## 界面设计参考

调整白板布局、层级、拖动反馈或键盘交互时，按需读 [UI/UX Pro Max](../../.agent/skills/ui-ux-pro-max/SKILL.md)。从仓库根目录运行以下命令可查找焦点管理建议。将建议应用到现有 DSH 控件、宿主主题和 React 视图中。

```sh
python .agent/skills/ui-ux-pro-max/scripts/search.py "keyboard focus" --domain ux -n 3
```

项目内的 skill 保留了上次白板改版使用的脚本、数据和参考文档。更新时核对[固定的上游提交](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/8dcc92c1970fa40d204dcdcce42bda9862371501/.claude/skills/ui-ux-pro-max)与[许可证](../../.agent/skills/ui-ux-pro-max/LICENSE)。

## 装配和导航

- DSH 模块加载器调用 `factory(require)`，factory 必须直接 `return { inject, apply }`，运行时只向宿主 `require('react')`。使用 `module.exports` 会导致白板入口消失。
- 主面板与侧栏分别调用 `ctx.slots.inject` 和 `register`，每个 slot 独立捕获错误并交回清理函数。两者的面板标识保持一致。
- [controller.js](controller.js) 管理跨视图状态、导航和草稿。[transport.js](transport.js) 负责 HTTP。异步结果按请求顺序和修订号合并；导航或清空输入前，检查当前视图和草稿仍属于发起操作的那次交互。
- 从卡片打开项目时，按已有绑定调用 `openSession`。`openWorkspace` 可能额外创建一条空会话。

## 刷新和拖动

- 视图订阅实际展示的状态。保留 [board-refresh.js](board-refresh.js) 的可见性检测、在途请求去重和卸载清理，避免后台面板反复拉取整板。
- 卡片排序和分隔条在指针移动时用 `requestAnimationFrame` 合并预览，结束时提交顺序或宽度。取消和卸载都应释放指针捕获、监听器及动画帧。相关入口是 [card-drag.js](card-drag.js) 与 [split-resizer.js](split-resizer.js)。
- 数据块展示复用 [content.js](content.js) 的注册表，按类型和版本选择渲染器。第三方渲染器缺失或出错时保留原始 JSON 展示。

本地有开发资料时，运行 `node .dev_content/scripts/client-smoke.mjs` 验证 factory、两个 slot 和双语字典。改刷新、排序或分栏时，还要实际操作受影响的页面。
