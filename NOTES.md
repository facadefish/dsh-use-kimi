# NOTES

状态：`0.4.1`（v0.5 方案的 v0.4.1 阶段）代码、复审修复与零额度测试已完成（`npm test` 40/40），文档已同步；v0.4.0 已提交并推送（`44af76f`），Kimi 对 `611b21a`/`95eca9d` 复审与最终验收为 **PASS**，并在隔离 `DSH_HOME` 下完成真实 DSH 0.4.0-rc.2 Web 验证（2026-12-31 19:00–19:06）。v0.4.1 已按 Kimi 评审（FAIL：S1–S5/D1/D2）修复，待提交后交 Kimi 复审；尚未打标签 / 发布 Release / 更新当前 web profile 依赖。
目标：把本机 Kimi Code 作为副服务和评审模型接入 DSH（ACP `kimi acp` 子进程），右侧「Kimi 协同」清单展示交给 Kimi 什么、进度与返回结果，侧栏审批/追问/编辑重发/看额度；不接 DSH 主模型、不浏览全部 Kimi Code 会话。
下次：1) 提交 v0.4.1 复审修复并交 Kimi 复审（全量方案评审会话 `session_8a5c647c-5b81-4c02-af23-e9eb9c9170b8`）→ 通过后在隔离 `DSH_HOME` 下做真实浏览器验收；2) 通过后打标签 / GitHub Release v0.4.1 tarball 并更新 web profile 依赖；3) 进入 v0.5.0 阶段（跨会话端到端协同、诊断/自检等，见 `DshUseKimi\方案-v0.5.md`）。
技能：无
最后决定：ACP（`kimi acp` 子进程）为主通道，KAP 仅可选的只读额度来源且不自动拉起 `kimi web`；不暴露审批工具（审批只走同源面板路由 `POST /kimi/api/permissions/:id/resolve`）；主 Agent 工具 6 个：`kimi_handoff`/`kimi_followup`/`kimi_status`/`kimi_wait`/`kimi_cancel`/`kimi_usage`；默认模式显式 `session/set_mode('default')` 并回读，不一致 fail closed，`auto`/`yolo` 仅用户明确切换；线程配置在线切换需逐项回读、部分失败回滚，忙碌/离线仅存期望值下次生效；线程/任务存 `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json`，设置存 `~/.dsh/dsh-use-kimi/settings.json`（`DSH_USE_KIMI_HOME` 可覆盖，旧 KAP 键忽略）；`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`（右侧栏 tab 为 0.4 API，不做旧版降级）；自实现 ACP 客户端保持零第三方依赖，客户端无 JSX 无构建；移除 v0.2.x KAP 会话浏览/WS/自动拉起/KAP 工具，不做 DSH MCP 转发给 Kimi。
更新日期：2027-01-01

## 当前状态（0.4.1，未提交）

- v0.4.1 改动（相对 `44af76f`）：`lib/threads.js`（工具轨迹详情/乱序合并/终态粘住/截断预算硬上限、`rootTaskId`/`revision`/`resendOf`、输入更新保留原 rawInput）、`lib/manager.js`（`kimi_followup` 同线程追加与排队、`updateThreadConfig` 在线事务/回读/回滚/忙碌只存期望值、`taskView` 增补字段、`resendTask` revision、预算清理广播 `tools` 全量列表）、`lib/routes.js`（`fail()` 透传 `err.details`）、`lib/tools.js`（六工具，`kimi_handoff` 去 `kind`，`kimi_followup` 新工具，`kimi_status` 更完整、模型侧渲染暴露队列/忙碌/超时且不泄露审批字段）、`client.js`（工具详情展开+复制+省略/截断提示、`tools` 事件刷新、配置实际/待生效/回滚提示、重发/尝试标签、评审者行独立静态 seam、时间/压力/按钮/错误提示全走 locale 词典、错误色用主题变量）、`tests/*`（复审后新增 7 项，共 40 项）、`package.json`（0.4.1）、README/README.en/docs/CHANGELOG/COMPATIBILITY/GUIDE 同步。
- 验证：`npm test` 40/40（2027-01-01 00:52）；`node --check` 通过。v0.4.1 UI 改动仅源码契约测试，未在真实浏览器逐项点验。
- Kimi 评审（2027-01-01 00:3x，FAIL）：S1 模型侧渲染缺队列/忙碌/超时事实（`kimi_followup`/`kimi_handoff`/`kimi_wait`）、S2 迟到 `tool_call(pending)` 降级终态、S3 工具详情预算可被未知 `content` 类型绕过且预算清理未广播 `tools`、S4 旧 `resendOf` 链 `revision`/`rootTaskId` 各算各的、S5 评审者标签硬塞配置区需独立 seam、D1 客户端残留硬编码中文与硬编码错误色、D2 文档五处与实现不一致。已全部修复并补回归测试；文档已按 D2 逐条核对。
- 下一步：提交 v0.4.1 → 交 Kimi 评审 → 通过后发布/更新 profile → 进入 v0.5.0（跨会话端到端协同、诊断/自检、安装/升级引导，按 `方案-v0.5.md`）。

## 当前状态（0.4.0）

- 仓库：`C:\Users\xushe\Documents\CCprojects\dsh-kimi-bridge`，上一发布点 `f7569ce`（v0.2.4）；当前 `main` 本地提交链 `b4c44cb`（v0.4.0）→ `70373a1`（首轮复审修复）→ `e2de79a`（二轮复审修复）→ `fb56631`（每次 SSE 连接前清 token、stop 时先 cancel/close 再结束子进程）→ `4f1b2c6`（NOTES 状态）→ `611b21a`（原生 EventSource 重连 onerror 清 token，Kimi 复审 PASS；未 tag / 未 push）。
- 实现文件：`index.js`、`client.js`、`lib/{acp,manager,routes,settings,threads,tools,usage}.js`、`tests/{fake-kimi.cmd,fake-kimi.mjs,manager.test.mjs,manifest.test.mjs,plugin-smoke.test.mjs,client-contract.test.mjs}`；删除旧 `lib/{hub,kap,ws}.js` 与 `test/`。
- 测试：`npm test` 28/28 通过（2026-12-31 18:49）。新增覆盖：SSE 会话隔离与面板 token、无 Origin / 无 token 审批被拒、模型侧审批字段剥离、模型传 `mode` 被拒、`session/load`/`resume` 回放与后台/迟到更新隔离（后台消息在下一任务启动后继续分片仍归后台）、客户端过期响应丢弃（源码契约）、`stop()` 先 cancel/close 再结束子进程、初始化失败子进程清理、`usagePollSeconds: 0` 启动不自动查询、用量压力档/建议字段。测试覆盖见 `docs/COMPATIBILITY.md`。
- 已做隔离 profile 安装验证：临时 `DSH_HOME` 下 `dsh plugin --profile verify add link:...dsh-kimi-bridge` 安装 `dsh-use-kimi 0.4.0` 成功，`dsh --profile verify --dump-config` 解析到 `dsh-use-kimi` 条目（临时目录已清理）；未启动真实 Web 界面验证。
- 真实 DSH 0.4.0-rc.2 Web 验证（2026-12-31 18:57–19:06，临时 `DSH_HOME` + `DSH_USE_KIMI_HOME`，端口 3099）：`dsh plugin --profile web add link:...dsh-kimi-bridge` 安装 0.4.0；Web 页面加载成功且首页资源清单含 `dsh-use-kimi/client.js`；通过面板路由提交真实任务后右侧「Kimi 协同」tab 自动打开，显示额度条（5h 7% / 月 9% / 压力宽松 / 账号 / 重置倒计时）、线程与任务、模型-思考-模式下拉（默认 `kimi-code/k3.2-flash` / high / default）、交给 Kimi 内容与思考/工具调用折叠；真实 `kimi acp` 权限请求在面板弹出审批卡（execute Bash 命令 + Approve once / Approve for this session / Reject），点 Reject 后 Kimi 返回“已拒绝、命令未执行”，任务变「已回复」；面板底部输入框追问“请只回复：收到”得到 #2 回复“收到”。另一次首次提交曾遇 `session/prompt: Authentication required: Concurrency limit triggered...`（Kimi 账号级临时限制，重试即恢复，非插件错误）。验证结束已关闭隔离服务、浏览器与测试进程并清理临时目录。
- 文档：`README.md`、`README.en.md`、`docs/{DETAIL,ARCHITECTURE,COMPATIBILITY}.md`、`docs/GUIDE.html` 已按 v0.4.0 重写；`CHANGELOG.md` 增加 0.4.0 条目。按复审删除过时的 `screenshots.json` 与旧 KAP 截图 `docs/images/panel.png`；`lib/acp.js` 的 `resolveKimiBin` 已实现 README 承诺的 `KIMI_CODE_HOME/bin` 查找；`lib/usage.js` 现在产出 `pressure` / `suggestion` 字段并在面板用量条显示压力档。
- 清理：`C:\Users\xushe\Documents\CCprojects\DshUseKimi\tmp\` 下探测脚本已删除（方案文档保留在 `DshUseKimi\`）。
- 待办：当前 web profile 依赖更新（需重启 DSH Web 生效）与标签/Release；Kimi 最终验收已 PASS。

## 历史记录（2026-12-31，0.2.4）

- v0.2.4 为 KAP 架构最后一版：DSH 0.4.0-rc.2 兼容性修复、`engines.dsh` 放宽、GitHub Release 已发布（`dsh-use-kimi-0.2.4.tgz` + `SHA256SUMS.txt`），web profile 依赖指向该 tgz。v0.4.0 将替换这些能力，不再维护 KAP 会话面板。

## 待回馈中央

- 无。
