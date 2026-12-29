# 1.24.44

## 中文

维护版本：清除 1.24.43 社区审核的一条 CSS lint 警告（`Avoid :has`）。

- 目标选择弹窗的选中项高亮从 `.target-choice-option:has(.target-choice-radio:checked)` 改为由 JS 切换 `is-selected` 类，显示效果不变，避免 `:has` 带来的大范围样式失效开销。
- 1.24.43 的全部功能（目标选择弹窗、中英文紧邻链接、行内公式与转义反引号修复、仓库瘦身）均保留。

## English

Maintenance release: clears the one CSS lint warning (`Avoid :has`) reported for 1.24.43.

- The target picker now marks the selected option with an `is-selected` class toggled in JS instead of `.target-choice-option:has(.target-choice-radio:checked)`; appearance is unchanged and broad selector invalidation is avoided.
- All 1.24.43 features (target picker, adjacent CJK/Latin linking, inline math and escaped backtick fixes, repository cleanup) remain.
