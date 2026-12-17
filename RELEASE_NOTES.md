# 1.24.39

## 中文

修复 1.24.38 引入的一个回归：**同一位置出现长短两个别名时，编辑视图只链了短的那个**（例如别名 `家电零部件` 和 `家电`，正文写 `家电零部件`，编辑视图变成 `[[家电]]零部件`，阅读视图正常）。

- 原因：1.24.38 为了让「滚动时按行缓存」在同一行被公式/代码块切成多段可见区域时只加入一次匹配，用「起始位置是否回退」来判断重复。但扫描结果在排序之前是**按结束位置**产出的：先产出 `家电`(0-2)，随后才产出 `家电零部件`(0-5)，后者起始位置不大于前者，就被当成重复丢掉了。结果最长匹配规则根本看不到它。
- 修复：去重键改为「行号 + 该行内的条目序号」，只去掉真正的重复项；所有长度不同的候选都会进入原有的最长匹配过滤。
- 实测（test 库）：`家电零部件` 在编辑视图和阅读视图都链成完整的 `家电零部件`；`家电`、`零部件` 单独出现时仍各自匹配；含数学公式把一行切成多段时，同一条匹配只出现一次；「只链一次」、callout、日文短词等回归用例与之前一致。
- 48 条单元测试通过，`npx eslint .` 无报错。

## English

Fixes a 1.24.38 regression: when a longer alias and a shorter one started at the same position (for example aliases `家电零部件` and `家电`, body text `家电零部件`), Live Preview linked only the shorter one (`[[家电]]零部件`) while the reading view was correct.

- Cause: the 1.24.38 per-line scan cache deduplicated matches across the visible ranges of one line by comparing start positions. Scan results arrive ordered by END position: `家电` (0-2) is emitted before `家电零部件` (0-5), so the longer match looked like a repeat and was dropped before the longest-match filter could see it.
- Fix: duplicates are keyed by line number plus the item's index in that line, so only true repeats are removed and all candidates reach the longest-match filter.
- Verified in the test vault: `家电零部件` links as the full alias in both views; `家电` and `零部件` on their own still match; a line split into several visible ranges by math still adds each match once; "Only link once", callouts and short Japanese keywords behave as before.
- 48 unit tests pass; `npx eslint .` is clean.
