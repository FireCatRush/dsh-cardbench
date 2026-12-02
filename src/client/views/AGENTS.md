# 白板视图与交互

[page.js](page.js) 组合白板、布局切换和归档箱。[notes.js](notes.js) 渲染卡片，[detail.js](detail.js) 提供详情与编辑，[idea-tree.js](idea-tree.js) 展示节点树。网格、并排和窄屏沿用同一套选择、编辑、归档与讨论操作。

## 界面和文案

- 颜色使用宿主主题变量 `--dsw-alias-*`。在亮色和暗色下检查焦点、选中态与次要文字。文案通过 `tr` 读取，图标按钮提供可读名称。
- 调整布局、层级和焦点时按需参阅仓库内的 [UI/UX Pro Max](../../../.agent/skills/ui-ux-pro-max/SKILL.md)。从根目录运行 `python .agent/skills/ui-ux-pro-max/scripts/search.py "keyboard focus" --domain ux -n 3` 可检索键盘焦点建议。[上游版本](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/8dcc92c1970fa40d204dcdcce42bda9862371501/.claude/skills/ui-ux-pro-max) · [许可证](../../../.agent/skills/ui-ux-pro-max/LICENSE)

## 按受影响的操作验收

- 按面板实际宽高检查。窄屏和短窗口打开详情表单后，正文和提交按钮应能滚动到达。
- 改动拖动手柄时，实测方向键排序、Esc 取消、触屏拖放后单击另一张卡。卡片正文和并排侧列应可自然滚动。
