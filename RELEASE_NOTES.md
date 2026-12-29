# 1.24.42

## 中文

整合社区贡献者 **Kflho** 的另外 2 个 PR（#35、#36），并沿用三库统一的测试与发布流程。

**新功能**
- 右键新增「转换本文档中所有该关键词链接」：一次把当前笔记里同一关键词的虚拟链接转换为真实链接，仍遵守「批量转换时跳过多目标链接」（#36）。
- 设置 → Conversion 新增「转换表格内的链接」（默认开启）：当前笔记预览、选区转换与上述关键词转换可处理表格单元格，并转义竖线（如 `[[目标\|显示文本]]`）避免拆列；多篇笔记 / 文件夹 / 整库批量转换仍固定跳过表格（#36）。

**界面改善**
- 设置项名称与说明压短到 1–2 行，统一中英文术语（heading / 模糊匹配 / 引用 / IME）；设置页分组、批量转换弹窗的复选框列表与按钮层级重新排版，不改匹配或转换行为（#35）。

**验证**
- `npm run build` 通过，`npx eslint .` 0 错误 0 警告，`npm test` **68 passed**（新增 4 条表格转换测试）。
- test 库实测：表格开关开/关两种行为、多目标链接默认跳过、设置页文案与新增开关均正常。
- 同步了三库统一的测试/发布脚本与 `SKILL.md`（副屏测试实例、社区复查、收尾新动态检查）。

感谢 Kflho 的持续贡献。

## English

Integrates two more community PRs from **Kflho** (#35, #36), with the shared three-vault test and release workflow in place.

**New features**
- New context-menu item "Convert all links of this keyword in this document": converts every virtual link of the same keyword in the current note, still respecting "skip multi-target links in batch convert" (#36).
- New setting "Convert links inside tables" (on by default): single-note preview, selection conversion and keyword conversion can now handle table cells and escape the pipe character (`[[target\|display]]`) so tables stay intact. Multi-note, folder and vault batch conversion still skips tables (#36).

**UI polish**
- Shorter setting names and descriptions (1–2 lines), consistent Chinese/English terminology (heading / fuzzy matching / reference / IME), and a cleaner settings page plus batch conversion dialogs with checkbox lists and better button hierarchy — no change to matching or conversion behaviour (#35).

**Verified**
- `npm run build` passes, `npx eslint .` is clean (0 errors, 0 warnings), `npm test`: **68 passed** (4 new table-conversion tests).
- Tested in the test vault: table conversion on/off, multi-target links skipped by default, settings copy and the new toggle.
- Synced the shared test/release scripts and `SKILL.md` used across all three plugin workspaces.

Thanks to Kflho for the continued contributions.
