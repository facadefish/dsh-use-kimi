## 改了什么

<!-- 一段话说明这个 PR 的目的 -->

## 为什么

<!-- 关联 Issue：Closes #123 -->

## 怎么验证

<!-- 列出在真实 DSH + Kimi 环境做过的步骤 -->

- [ ] 语法检查通过（`node --check` / `new Function`）
- [ ] 面板首屏、会话切换、发送、审批各跑通一次
- [ ] token 未出现在 `/kimi/api/state`、SSE、DOM、localStorage/sessionStorage
- [ ] 跨源请求仍返回 403
- [ ] 断连 5 秒内显示「未连接」，恢复后自动重连
- [ ] `CHANGELOG.md` 已更新

## 截图

<!-- 界面改动请附前后对比，记得打码个人信息 -->
