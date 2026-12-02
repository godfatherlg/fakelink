# 1.24.38

## 中文

滚动卡顿修复：插件不再在每次视口变化时把可见文字整块重扫一遍。

- **按行缓存扫描结果**：滚动时反复重扫的其实是同一批行，现在一行只扫一次；编辑、切换笔记、改设置、索引更新都会让缓存失效，只重算受影响的区域。
- **降低单字符开销**：中日韩字符、数字、标点不再每个字符走一次 Unicode 属性正则，也不再为每个字符分配数组和 Set；只有少见字符才回退到正则。
- **同时修掉一个隐藏问题**：公式/代码块会把一行切成多段可见区域，同一行的匹配会被重复加入；现在同一条匹配只加一次。

实测（1,600+ 笔记的库，同一篇笔记、同一滚法）：

| 场景 | 改前 | 改后 |
|---|---|---|
| 普通笔记（6 个链接）脚本滚动 50 步 | 3 次约 70ms 卡顿 | **0 次** |
| `常错的公式`（116KB，公式多）脚本滚动 60 步 | 3 次 92–96ms | 1–2 次 69–82ms（低于插件关闭时的 3 次 75–81ms） |
| 普通笔记，真实鼠标 99 次滚轮 / 9900 像素 | — | 3 次 75–91ms，p95 帧间隔 17ms |
| 单次重建 decoration 耗时（滚动时） | 18–45ms | 2–6ms |

公式笔记剩余的少量卡顿来自 Obsidian 自身渲染公式（关闭插件时同样存在），不是本插件。

- 48 条单元测试通过（新增词边界快速路径与 Unicode 正则的一致性检查）；`npx eslint .` 无报错。
- 编辑视图、阅读视图、callout 的判定逻辑均未改动，只优化扫描方式。

## English

Scrolling fix: the plugin no longer re-scans all visible text on every viewport change.

- **Scan results are cached per line**: scrolling kept re-scanning the same visible lines; each line is now scanned once. Edits, note switches, settings changes and index updates invalidate the cache, so only the affected lines are recomputed.
- **Cheaper per-character work**: Chinese/Japanese/Korean characters, digits and punctuation are decided by code point instead of a Unicode-property regex, and no array or set is allocated per character; only rare characters fall back to the regex.
- **Also fixed a hidden problem**: math and code widgets cut a line into several visible ranges, and the same match was added once per range; each match is now added exactly once.

Measured on a 1,600-note vault, same note and same scroll:

| Case | Before | After |
|---|---|---|
| Ordinary note (6 links), scripted 50 steps | 3 stalls of ~70 ms | **0** |
| `常错的公式` (116 KB, formula-heavy), scripted 60 steps | 3 stalls of 92-96 ms | 1-2 of 69-82 ms (below the 3 x 75-81 ms seen with the plugin disabled) |
| Ordinary note, real mouse wheel, 99 events / 9900 px | - | 3 stalls of 75-91 ms, p95 frame gap 17 ms |
| Decoration rebuild time while scrolling | 18-45 ms | 2-6 ms |

The remaining stalls on the formula note come from Obsidian rendering the math itself (the same stalls happen with the plugin disabled).

- 48 unit tests pass (new: the fast word-boundary path agrees with the Unicode regex); `npx eslint .` is clean.
- No change to the editor, reading view or callout matching logic - only to how the scan is performed.
