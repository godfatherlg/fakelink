# 1.24.45

## 中文

**新功能**
- 外观新增独立开关「压暗非激活分栏」（与原有「失焦蒙版」互不依赖，可单独开启）：
  - 窗口有焦点时，只保留当前激活的分栏明亮，其余分栏压暗；主区、侧边栏及其内部多个分栏都适用。
  - 未激活的侧边栏连同左侧/右侧功能栏、顶部切换按钮、工具栏、底部库名栏和分隔线按**整列一块遮罩**压暗，不产生亮块或白线；侧边栏激活时则只压暗该侧栏里未激活的分栏；侧边栏收起时功能栏跟随主区保持明亮。
  - 两个开关同时开启时，窗口失焦压暗整窗、窗口有焦点压暗非激活分栏，两层互斥不叠加。
- 右键虚拟链接（含表格单元格）与命令面板新增「排除本文档中所有该关键词链接」（#44，感谢 Kflho）：只作用于当前笔记，用 `ignoredOccurrences` 的 `allOccurrences` 标记，之后新增的同关键词链接也会自动隐藏；如需撤销可在 `data.json` 中删除对应记录。

**验证**
- `npm run build` 通过，`npx eslint .` 0 错误 0 警告，`npm test` **84 passed**（新增 3 条）。
- test 库与主库 OB 实测：左右侧栏切换焦点、侧栏收起、关键词选择器与整篇排除均正常；未使用 CSS `:has`，避免社区样式 lint 警告。

## English

**New features**
- New independent Appearance switch "Dim inactive panes" (separate from the existing "Unfocused mask", usable on its own):
  - While Obsidian has focus, only the active pane stays bright; all other panes dim, including the main area, sidebars and any splits inside them.
  - An unfocused sidebar dims as **one column** together with its side ribbon, toggle button, toolbar, bottom vault-profile bar and separator lines — no bright blocks or seams. When a sidebar is active, only its inactive sub-panes dim; when collapsed, its ribbon stays bright like the main area.
  - With both switches on, the whole workspace dims when the window loses focus and inactive panes dim when it has focus; the two never stack.
- New right-click item (including table cells) and command "Exclude all links of this keyword in this document" (#44, thanks to Kflho): scoped to the current note, stored as an `allOccurrences` record in `ignoredOccurrences` so links added later are hidden too; remove the record from `data.json` to undo.

**Verified**
- `npm run build` passes, `npx eslint .` is clean (0 errors, 0 warnings), `npm test`: **84 passed** (3 new tests).
- Tested in the test vault and main OB vault: sidebar focus switching, collapsed sidebar, keyword picker and note-wide exclusion. No CSS `:has` used, avoiding the community style-lint warning.
