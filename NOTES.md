# NOTES

状态：进行中
目标：修掉面板塌成顶栏的布局问题，并把 v0.2.2 发布到 GitHub／npm／DSH 插件市场
下次：等仓库创建满 1 天（2026-12-01T01:08:50Z）后推 `add-dsh-use-kimi` 分支并开 awesome-dsh-plugin PR（条目已指向 v0.2.2 tarball）；npm 发布需要用户先在本机 `npm login`
技能：无
最后决定：面板自己量高度并写内联像素值（宿主高度不可信时回退视口）；版本 0.2.2
更新日期：2026-12-01

## 本轮记录

- 仓库：https://github.com/facadefish/dsh-use-kimi（Public、MIT），提交 `e072791`，标签与 Release `v0.2.2`，附 `dsh-use-kimi-0.2.2.tgz`。
- 修的 bug：宿主容器高度变成 `auto`（窗口刚变尺寸、抽屉/全局面板切换、极矮窗口）时，`.kb-root` 的 `height:100%` 退化成按内容算高——内容少塌成 48px 顶栏，内容多撑出滚动条。
- 做法：新增 `useFillHeight()`，用 ref 回调 + state 追踪根节点（首屏加载态与正常态是两棵 DOM），挂载时同步量一次，监听 `ResizeObserver`／`window.resize`／`visualViewport.resize`／`visibilitychange`，把「宿主可信高度或视口兜底」写成内联像素高度。后台标签页里 rAF 会被挂起，故不可见时改用 `setTimeout`。
- 已验证：`.frame` 高度改 `auto` 时，修复前 `.kb-root` 涨到 5430px、修复后稳定 799px；`.mainPanel` 高度改 0 时面板仍撑满 799px；`document.visibilityState === 'hidden'` 下打开面板也能正确量高。
- 待办：npm 发布（缺登录态）、awesome-dsh-plugin PR（年龄门槛 12 分钟内到期）、GitHub 社交预览图需人工上传。
- 协议参考：`~/.dsh/skills/use-kimi-code/scripts/kap.mjs`（本轮未改动项目内技能）。

## 待回馈中央

- 无（本轮为发布与缺陷修复，暂未沉淀跨项目事实）