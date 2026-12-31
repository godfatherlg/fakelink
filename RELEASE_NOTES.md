# 1.24.46

## 中文

维护版本：修复 1.24.45「压暗非激活分栏」在 Hover Editor 浮窗上的两条竖线。

- 遮罩层级从 `9999 / 999999` 降到 `30`：高于工作区内部元素（拖拽手柄 15、功能栏 10），低于 Hover Editor 浮窗（`41~43`）和 Obsidian 弹窗。浮窗最大化时不再被左右整列遮罩压出两条竖直明暗分界，浮窗完整盖住遮罩。
- 开启分栏压暗时，所有 `.workspace-leaf-resize-handle`（含 `:hover`、`.is-active` 的深蓝 accent 高亮）的边框与背景均透明，明暗交界处不再出现分隔线或深蓝线；拖拽调整侧栏宽度照常可用。
- 1.24.45 的功能（独立「压暗非激活分栏」开关、整列遮罩、#44 关键词整篇排除）均保留。

## English

Maintenance release: fixes the two vertical edges that 1.24.45's "Dim inactive panes" masks drew over Hover Editor popovers.

- Lowered the mask z-index from `9999 / 999999` to `30`: above workspace internals (resize handles 15, ribbons 10) but below Hover Editor popovers (`41–43`) and Obsidian modals. Maximised hover windows are no longer crossed by the left/right column mask edges and now cover the masks cleanly.
- While pane-focus dimming is on, all `.workspace-leaf-resize-handle` elements (including `:hover` and `.is-active` accent highlights) have transparent borders and backgrounds, so no divider or dark-blue line appears at the dim/bright boundary. Dragging to resize sidebars still works.
- All 1.24.45 features (independent "Dim inactive panes" switch, column-wide masks, #44 note-wide keyword exclusion) remain.
