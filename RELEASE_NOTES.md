# 1.24.40

## 中文

整合社区贡献者 **Kflho** 的 6 个 PR（#27、#28、#30、#31、#32、#33），并已逐一适配当前 1.24.39 代码、补跑回归测试。

**修复**
- 裸网址（`www.example.com`、`https://example.com/...`）里的词不再被渲染成虚拟链接或批量转换，网址后的正文仍正常链接（#27）。
- 修复围栏代码块的结束判断：代码块正文不再被批量转换或「只链一次」误判为正文（#32）。
- 实时预览的表格单元格里，右键「加入排除关键词」/「排除此文件」后链接立即消失，不必改文档或重开笔记（#33）。
- 「选择笔记…」弹窗选完一篇后保持打开，可以连续点选多篇笔记，不再互相覆盖（#28）。

**新功能**
- 右键菜单新增「仅本次排除该关键词」：只隐藏当前这一处，同一关键词的其他出现照常链接；实时预览、阅读视图、批量转换预览一致。记录保存在 `data.json` 的 `ignoredOccurrences`（#30）。
- 多笔记批量转换弹窗改为复选框列表，支持全选/取消；新增「转换文件夹内所有笔记的虚拟链接」和「转换整个仓库所有笔记中的虚拟链接」两个命令（#31）。批量转换仍然跳过表格，与原有设计一致。

**验证**
- `npm run build` 通过，`npx eslint .` 0 错误 0 警告，`npm test` **64 passed**（新增 16 条测试）。
- test 库实测：网址排除、代码块排除、表格立即刷新、单处排除、多篇连续选择、复选框与文件夹/整库命令均通过。

感谢 Kflho 的细致测试与贡献。

## English

Integrates six community PRs from **Kflho** (#27, #28, #30, #31, #32, #33), adapted to the current 1.24.39 code and regression-tested.

**Fixes**
- Keywords inside bare URLs (`www.example.com`, `https://example.com/...`) are no longer rendered as virtual links or converted; prose after a URL is still linked (#27).
- Fenced code block closing detection is fixed: block contents are no longer converted or counted by "Only link once" (#32).
- In Live Preview tables, excluding a keyword or a file now refreshes the rendered cell links immediately, without editing or reopening the note (#33).
- "Choose notes..." stays open after a pick so several notes can be chosen in one session instead of replacing the previous one (#28).

**New features**
- New context-menu item "Exclude this keyword here only": hides just that one occurrence in Live Preview, Reading View and the batch-conversion preview, leaving other occurrences linked. Records are stored in `data.json` under `ignoredOccurrences` (#30).
- The multi-note batch conversion dialog now has checkboxes with select-all, and two new commands convert all virtual links in a folder or in the entire vault (#31). Tables remain skipped in batch conversion as before.

**Verified**
- `npm run build` passes, `npx eslint .` is clean (0 errors, 0 warnings), `npm test`: **64 passed** (16 new tests).
- Tested in the test vault: URL exclusion, code-block exclusion, immediate table refresh, single-occurrence exclusion, multi-pick, checkboxes and folder/vault commands.

Thanks to Kflho for the thorough testing and contributions.
