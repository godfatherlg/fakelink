---
name: release
description: fakelink 无人值守发布与 Obsidian Community 复查流程（先 Back to dashboard 再刷新；警告最多修 1 次）
---

# fakelink release 流程

仅当用户明确说「release」时才执行；平时改完代码只提交审查结论或修改方案，不自动 commit / 升版本 / 打 tag / 推送 / 发布。

## 1. 发布前
- 提交待发布改动，工作区干净。
- 同步 `RELEASE_NOTES.md`（中英双语：先 `## 中文`，再 `## English`，两段内容对应）、`RELEASE_NOTES.zh-CN.md`。
- 同步 `src/whatsNew.ts` 的 `WHATS_NEW_VERSION` 为即将 bump 的版本号，并更新 `WHATS_NEW` 文案（英文原文 + `src/lang/helpers.ts` 的 zhCN 中文翻译）；弹窗条件 `WHATS_NEW_VERSION === manifest.version && lastSeenVersion !== 当前版本`，忘记同步会导致更新后不弹「What's new」。
- 运行 `./release.ps1`（bump → 提交 fix → chore 提交 → 打 tag → push，GitHub Actions 自动构建并创建 Release，body 用 `RELEASE_NOTES.md`，附件 `main.js/manifest.json/styles.css`）。不要手动 `gh release create`。
- 若 `gh release download` 偶发 502，用本地同一份构建复制部署到 `J:\OB\.obsidian\plugins\fakelink` 与 `F:\OBtest\test\.obsidian\plugins\fakelink`，逐文件校验 SHA256。

## 2. Community check（严格四步，绝不卡在 /check-release）
使用已登录专用 Edge：`--remote-debugging-port=9223 --user-data-dir=C:\Users\Administrator\AppData\Local\faketime-community-check-profile`（绝不删除该 profile；结束后只结束匹配该 profile 与端口 9223 的 Edge 进程）。

直接运行带硬护栏的脚本完成全部四步：
```bash
node scripts/community-check.mjs fakelink <target-version>
```
脚本保证的顺序（手改脚本时也必须遵守）：
1. 打开 `https://community.obsidian.md/account/plugins/fakelink`，点「Check for new releases」；
2. **循环等待**直到 URL 进入 `/check-release` **且**「Back to dashboard」链接出现，点击它；
3. **确认 URL 已回到 dashboard**（不含 `/check-release`）；**只要 URL 含 `/check-release` 就绝不执行 `Page.reload`**；
4. 在 dashboard 上 `Page.reload`，轮询直到目标版本 `Completed`，读取 Warning / Error / CSS lint。

## 3. 发现警告时（最多修 1 次）
当前版本出现橙色 Warning、红色 Error，或 Obsidian 样式兼容 / CSS lint 警告（如 `css-display-contents`）：
- **最多只改 1 次代码、只重新 release 1 个版本**（不能只把修复留在工作区，也不能反复改、反复发）；
- 再按上面四步复查一次；
- **无论复查结果是警告已消失还是仍有警告，都立即停下来如实反馈用户**，由用户人工决定是否继续。
- 蓝色 Recommendation（如 Clipboard Access 信息披露）不算警告；历史版本旧 Warning 不算当前版本警告。

## 4. 最后一步：只读查新动态（本次 release 开始后）
`release.ps1` 启动时把 UTC 时间戳写入 `C:\Users\Administrator\AppData\Local\faketime-community-check-profile\release-start.json`。收尾时运行：
```bash
node scripts/check-news.mjs
```
只读汇总（时间窗 = 本次 release 开始后，范围 = 三个仓库 `godfatherlg/fakecard`、`godfatherlg/faketime`、`godfatherlg/fakelink`）：
- Obsidian Community 账号消息（专用 Edge / profile；绝不刷新 `/check-release`；只结束本脚本启动的专用 Edge）；
- GitHub 未读通知；
- 该时间之后新建或更新的 issues、别人开的 PR、别人合并的 PR。

只报告，不自行回复、关闭、合并或处理；有则在最终回复里提示「账号下有新消息，请去看一下」并简述可见内容，没有则如实说明无新动态。

## 副屏规则（2026-12-29 用户要求，三个工作区一致）
- **Obsidian UI 测试实例**（`scripts/test-obsidian.ps1` → `scripts/launch-test-obsidian.mjs` → `scripts/test-obsidian-open.mjs`）一律放到**副屏**（非主显示器；当前为竖屏 1440×2560，坐标 -1440,-944，窗口 1400×1900），**绝不最大化覆盖主屏**，且**从第一帧就在副屏、绝不在主屏闪一下/白一下，也绝不弹设置页或「信任仓库作者」**：
  - `launch-test-obsidian.mjs` 用 `spawn(..., { windowsHide: true, detached: true })` 启动，30ms 轮询 CDP 并调用 `scripts/secondary-display.mjs` 的 `PLACE_ON_SECONDARY_JS` 移动所有窗口；窗口保持隐藏直到 `test-obsidian-open.mjs` 完成后由 `REVEAL_WINDOWS_JS` 显示（避免 Obsidian 自身 `ready-to-show` 造成空白白闪）；`move()` 只在坐标变化时 `setBounds`，localStorage 只在值变化时写；`browser-window-created` + `show` 钩子接管后续窗口。
  - `UserData/obsidian.json` 必须写**无 BOM UTF-8**（`[System.IO.File]::WriteAllText(..., New-Object System.Text.UTF8Encoding($false))`），保留固定 vault ID 与 ts；PowerShell 5.1 `Set-Content -Encoding UTF8` 的 BOM 会让 Obsidian 每次重新注册库并弹信任/设置窗口。
  - 几何缓存到 `%LOCALAPPDATA%\faketime-community-check-profile\secondary-display.json`；无副屏时只允许主屏左上角 1200×900 小窗口。
- **release 后的 community check 专用 Edge** 用 `.\scripts\open-community-edge.ps1 -PluginId <plugin-id>` 启动（带 `--window-position` / `--window-size`），同样放副屏；不要直接无参数启动 Edge 让窗口盖住主屏。
