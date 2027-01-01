# 1.24.47

## 中文

维护版本：继续完善 1.24.45 引入的「压暗非激活分栏」与标题栏阴影的对齐。

- 删掉单独盖在 `.titlebar` 上的遮罩（之前在左上角与左侧整列遮罩叠成约 0.44 的黑带）；标题栏本身透明，直接透出 `.workspace` 的整窗/整列遮罩，各处深浅一致。
- 右上角最小化 / 最大化 / 关闭按钮容器本身有不透明白底，现以更高优先级设为透明，让按钮随所在列一起变暗。
- `.titlebar` 层级降到 `40`（低于设置弹窗 `50` 和 Hover Editor 浮窗 `41~43`）：打开设置时不再有暗条盖住弹窗顶部，关闭按钮可正常点击。
- 插件重载后在 `onLayoutReady` 重算激活分栏与侧栏宽度，起始阴影立刻正确，不再需要手动切换焦点才刷新。

## English

Maintenance release: further refines the "Dim inactive panes" shading and titlebar alignment introduced in 1.24.45.

- Removed the separate `.titlebar` overlay, which stacked with the left-column mask at the top-left corner (~0.44 darkness). The transparent titlebar now shows the workspace's own window/column masks uniformly.
- The opaque right titlebar button container is now transparent at higher specificity, so the minimize/maximize/close buttons dim together with their column.
- Lowered `.titlebar` to z-index `40` (below the settings modal `50` and Hover Editor popovers `41–43`), so opening Settings never gets a dimmed bar over its top and the close button stays clickable.
- Recalculates pane-focus classes and sidebar widths on `onLayoutReady`, so a plugin reload shows the correct initial shading immediately without having to switch panes first.
