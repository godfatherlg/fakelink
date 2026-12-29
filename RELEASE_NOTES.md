# 1.24.41

## 中文

维护版本：清除 1.24.40 社区审核的一条 `obsidianmd/prefer-create-el` 警告。

- 多笔记批量转换弹窗里的两处 `createEl('span', ...)` 改为 Obsidian 的 `createSpan(...)`，行为与样式完全不变。
- 1.24.40 的功能（裸网址与代码块排除、表格即时刷新、单处排除、批量转换复选框与文件夹/整库命令）均保留。

## English

Maintenance release: clears the one `obsidianmd/prefer-create-el` warning reported for 1.24.40.

- Two `createEl('span', ...)` calls in the multi-note batch conversion dialog now use Obsidian's `createSpan(...)`; appearance and behaviour are unchanged.
- All 1.24.40 features (bare URL and code-block exclusion, immediate table refresh, single-occurrence exclusion, batch checkboxes and folder/vault commands) remain.
