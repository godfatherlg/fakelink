# 1.24.43

## 中文

整合社区贡献者 **Kflho** 的 5 个 PR（#37、#38、#39、#41、#43）。

**新功能 / 体验**
- 关键词匹配到多篇同名笔记时，所有转换入口统一弹出「选择链接目标」窗口：显示候选笔记与所在文件夹、行上下文、转换前/后实时预览，可选目标或跳过，取消不改任何笔记；旧的 `skipMultipleTargets` 设置已被取代（#39）。
- 空格分词语言的英文关键词紧邻中日韩文字（如 `见task note`、`task note见`）现在无需空格也能链接；以中文或标点开头的混合名紧跟拉丁文本也能扫到（#43）。按保守方案，英文/数字开头的混合名紧跟英文（`abcB站`、`xtask笔记`）以及 `C++x` 仍保持原有词边界行为。

**修复**
- 行内公式 `$...$` 不再跨段配对，孤立 `$` 不会再把后面几十行吞进排除区间；按 Obsidian 规则处理空格与转义（#37）。
- 转义的反引号 `` \` `` 不再被当作行内代码起点，避免后续代码区间错位、代码内容漏出（#38）。

**仓库清理**
- 删除从 `obsidian-releases` fork 继承的 21 个无关文件与模板工作流；`release.ps1` 增加断言，防止这些文件再次被带入（#41）。

**验证**
- `npm run build` 通过，`npx eslint .` 0 错误 0 警告，`npm test` **81 passed**（新增 13 条测试）。
- test 库实测：重名笔记目标选择弹窗与写入、中英文紧贴链接、开关与已有功能回归均正常；社区复查 0 警告。

感谢 Kflho 持续、细致的贡献。

## English

Integrates five more community PRs from **Kflho** (#37, #38, #39, #41, #43).

**New features / UX**
- When a keyword matches several notes with the same name, every conversion path now opens a target picker: candidate notes with folders, line context and a live before/after preview, plus a skip option; cancelling changes nothing. This replaces the old `skipMultipleTargets` setting (#39).
- Spaced-script English keywords adjacent to CJK text (such as `见task note` or `task note见`) now link without a space, and CJK/punctuation-leading mixed names are scanned even right after Latin text (#43). Under the conservative option, Latin/digit-leading mixed names right after Latin text (`abcB站`, `xtask笔记`) and `C++x` keep their existing word-boundary behaviour.

**Fixes**
- Inline math `$...$` no longer pairs across paragraphs: a lone `$` can no longer swallow dozens of later lines into the excluded intervals; Obsidian's whitespace and escape rules are respected (#37).
- A backslash-escaped backtick (`` \` ``) is no longer treated as an inline-code opener, preventing shifted code spans from leaking content (#38).

**Repository cleanup**
- Removed 21 unrelated files and template workflows inherited from the `obsidian-releases` fork; `release.ps1` now aborts if any of them reappear (#41).

**Verified**
- `npm run build` passes, `npx eslint .` is clean (0 errors, 0 warnings), `npm test`: **81 passed** (13 new tests).
- Tested in the test vault: duplicate-name target picker and conversion, adjacent CJK/Latin linking, and existing behaviours; community review is clean (0 warnings).

Thanks again to Kflho for the thorough and careful contributions.
