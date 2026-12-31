# NOTES

状态（2026-12-31）：版本 `0.2.4`，适配 DSH `0.4.0-rc.2`（`engines.dsh` 扩为 `>=0.2.2-rc.5 <0.5.0-0`；0.4 变更的 `input-trigger`、`client-commands`、`cordis-std-timer` 均不涉及本插件）。GitHub Release `v0.2.4` 已发布（`dsh-use-kimi-0.2.4.tgz` + `SHA256SUMS.txt`），web profile 依赖已切到该 tgz；`awesome-dsh-plugin` 目录更新 PR #28526 待维护者合并。
目标：把本机 Kimi Code（KAP）接进 DSH 侧栏与工具，支持逐回合流、审批/纠偏/取消与额度显示；DSH 0.2.2+ 单兼容线。
下次：等 `awesome-dsh-plugin` PR #28526 合并；npm 发布需要用户先在本机 `npm login`；GitHub 社交预览图需人工上传。
技能：无
最后决定：`engines.dsh` 单兼容线放宽到 `<0.5.0-0`（`<0.5.0` 在 `includePrerelease` 下会放行 `0.5.0-rc.1`）；安装方式 C 指向 Release tgz 而非 npm；`defaultCwd` 优先于 DSH 当前工作目录。
更新日期：2026-12-31

## 当前状态（0.2.4）

- 仓库：https://github.com/facadefish/dsh-use-kimi（Public、MIT），提交 `661d564`，标签与 Release `v0.2.4`，附 `dsh-use-kimi-0.2.4.tgz` 与 `SHA256SUMS.txt`。
- 兼容性：DSH `0.4.0-rc.2` 下 `evaluatePluginCompatibility()` 无未满足要求；隔离宿主加载无告警、六个 `kimi_*` 工具注册、`/kimi/api` 未鉴权 401 / 鉴权后 `/kimi/api/state` 200、客户端脚本 `node --check` 与真实浏览器面板均通过（详见 `docs/COMPATIBILITY.md`）。
- 0.4 修复：`engines.dsh` 放宽到 `>=0.2.2-rc.5 <0.5.0-0`；`defaultCwd` 优先；插件停止后 KAP 发现直接返回；删除/归档会话同步清理 `sessionsExtra`；未来额度重置时间按未来时长格式化；新增 `test/manifest.test.js` 校验宿主范围与版本一致（`npm test` 9/9 通过）。
- 安装：`dsh plugin --profile web add https://github.com/facadefish/dsh-use-kimi/releases/download/v0.2.4/dsh-use-kimi-0.2.4.tgz`；也可在 DSH「插件 → 发现」搜 `dsh-use-kimi`（目录条目待 PR #28526 合并后指向 0.2.4）。
- 待办：`awesome-dsh-plugin` PR #28526（v0.2.4 tarball）；npm 发布（缺登录态）；GitHub 社交预览图人工上传。

## 历史记录（2026-12-01，0.2.2）

- 修的 bug：宿主容器高度变成 `auto`（窗口刚变尺寸、抽屉/全局面板切换、极矮窗口）时，`.kb-root` 的 `height:100%` 退化成按内容算高——内容少塌成 48px 顶栏，内容多撑出滚动条。
- 做法：新增 `useFillHeight()`，用 ref 回调 + state 追踪根节点（首屏加载态与正常态是两棵 DOM），挂载时同步量一次，监听 `ResizeObserver`／`window.resize`／`visualViewport.resize`／`visibilitychange`，把「宿主可信高度或视口兜底」写成内联像素高度。后台标签页里 rAF 会被挂起，故不可见时改用 `setTimeout`。
- 已验证：`.frame` 高度改 `auto` 时，修复前 `.kb-root` 涨到 5430px、修复后稳定 799px；`.mainPanel` 高度改 0 时面板仍撑满 799px；`document.visibilityState === 'hidden'` 下打开面板也能正确量高。
- 协议参考：`~/.dsh/skills/use-kimi-code/scripts/kap.mjs`（本轮未改动项目内技能）。

## 待回馈中央

- 无（本轮为 0.4 兼容与发布，暂未沉淀跨项目事实）
