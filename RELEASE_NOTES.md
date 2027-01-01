# 1.24.48

## 中文

整合社区贡献者 **Kageetai** 的 PR #45。

**新功能（默认关闭）**
- 设置 → Files 新增「遵循 Obsidian 的排除文件设置」（`respectObsidianExclusions`）：开启后，Obsidian「设置 → 文件与链接 → 排除的文件」中的路径不再作为虚拟链接目标，**即使笔记带有 FakeLink 包含标签**；右键菜单也会对这类文件隐藏「Include this file」。
- 修改 Obsidian 排除列表时，即使文件 mtime 未变也会重建索引，下次索引重建即生效；若 Obsidian 内部 matcher `metadataCache.isUserIgnored` 不可用，则自动回退到插件原有过滤规则。

**验证**
- `npm run build` 通过，`npx eslint .` 0 错误 0 警告，`npm test` **86 passed**（新增 2 条测试）。
- 独立 9222 测试实例实测：开关默认关、打开生效、`isUserIgnored` stub 匹配正常；测试库临时文件已清理。

感谢 Kageetai 的贡献。

## English

Integrates community PR #45 from **Kageetai**.

**New feature (off by default)**
- New "Respect Obsidian’s excluded files" switch (`respectObsidianExclusions`) under Files: when enabled, paths listed in Obsidian's **Settings → Files and links → Excluded files** are skipped as virtual link targets, **even if tagged to include**; the file menu also hides "Include this file" for those notes.
- Changes to Obsidian's exclusion list trigger re-indexing even when a file's mtime is unchanged, taking effect on the next index rebuild. If Obsidian's internal `metadataCache.isUserIgnored` matcher is unavailable, the plugin falls back to its own filters.

**Verified**
- `npm run build` passes, `npx eslint .` is clean (0 errors, 0 warnings), `npm test`: **86 passed** (2 new tests).
- Tested in the dedicated 9222 test instance: setting defaults to off, enabling works, stubbed `isUserIgnored` matches; temporary test files cleaned up.

Thanks to Kageetai for the contribution.
