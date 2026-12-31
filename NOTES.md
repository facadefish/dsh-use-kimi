# NOTES

状态：`0.4.0` 代码与零额度测试已完成（`npm test` 28/28），文档已按 v0.4.0 重写；本地提交 `b4c44cb`（v0.4.0），其后按 Kimi 复审修复（SSE 会话隔离/面板 token/模型视图、后台消息归属、客户端过期响应丢弃与重连清 token、`stop()` cancel→close→kill、`usagePollSeconds:0` 等）见最新 `git log`；Kimi 对提交 `611b21a` 的最终复审结论为 **PASS**（2026-12-31 18:55）。尚未在真实 DSH Web 加载验证、未打标签 / 发布 Release / 更新 web profile 依赖。
目标：把本机 Kimi Code 作为副服务和评审模型接入 DSH（ACP `kimi acp` 子进程），右侧「Kimi 协同」清单展示交给 Kimi 什么、进度与返回结果，侧栏审批/追问/编辑重发/看额度；不接 DSH 主模型、不浏览全部 Kimi Code 会话。
下次：1) 在真实 DSH 0.4.0-rc.2 Web 验证右侧栏 tab 注册/标题/自动展开/`openTab(params)`、审批卡允许/拒绝、底部追问、模式切换、用量条在线与离线、卸载后无 `kimi acp` 子进程；2) 真实 `kimi acp` 端到端（评审 prompt 流式、思考、工具轨迹、`kimi_wait` 取回；确认账号无并发限制）；3) git 提交、标签、GitHub Release tarball、更新 web profile 依赖与 `awesome-dsh-plugin` 条目；4) 交 Kimi（3.1 pro）按方案 v0.5 验收清单最终评审。
技能：无
最后决定：ACP（`kimi acp` 子进程）为主通道，KAP 仅可选的只读额度来源且不自动拉起 `kimi web`；不暴露审批工具（审批只走同源面板路由 `POST /kimi/api/permissions/:id/resolve`）；主 Agent 工具 5 个：`kimi_handoff`/`kimi_status`/`kimi_wait`/`kimi_cancel`/`kimi_usage`（`kimi_followup` 延后 v0.4.1，面板底部输入已可追问）；默认模式显式 `session/set_mode('default')` 并回读，不一致 fail closed，`auto`/`yolo` 仅用户明确切换；线程/任务存 `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json`，设置存 `~/.dsh/dsh-use-kimi/settings.json`（`DSH_USE_KIMI_HOME` 可覆盖，旧 KAP 键忽略）；`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`（右侧栏 tab 为 0.4 API，不做旧版降级）；自实现 ACP 客户端保持零第三方依赖，客户端无 JSX 无构建；移除 v0.2.x KAP 会话浏览/WS/自动拉起/KAP 工具，不做 DSH MCP 转发给 Kimi。
更新日期：2026-12-31

## 当前状态（0.4.0）

- 仓库：`C:\Users\xushe\Documents\CCprojects\dsh-kimi-bridge`，上一发布点 `f7569ce`（v0.2.4）；当前 `main` 本地提交链 `b4c44cb`（v0.4.0）→ `70373a1`（首轮复审修复）→ `e2de79a`（二轮复审修复）→ `fb56631`（每次 SSE 连接前清 token、stop 时先 cancel/close 再结束子进程）→ `4f1b2c6`（NOTES 状态）→ `611b21a`（原生 EventSource 重连 onerror 清 token，Kimi 复审 PASS；未 tag / 未 push）。
- 实现文件：`index.js`、`client.js`、`lib/{acp,manager,routes,settings,threads,tools,usage}.js`、`tests/{fake-kimi.cmd,fake-kimi.mjs,manager.test.mjs,manifest.test.mjs,plugin-smoke.test.mjs,client-contract.test.mjs}`；删除旧 `lib/{hub,kap,ws}.js` 与 `test/`。
- 测试：`npm test` 28/28 通过（2026-12-31 18:49）。新增覆盖：SSE 会话隔离与面板 token、无 Origin / 无 token 审批被拒、模型侧审批字段剥离、模型传 `mode` 被拒、`session/load`/`resume` 回放与后台/迟到更新隔离（后台消息在下一任务启动后继续分片仍归后台）、客户端过期响应丢弃（源码契约）、`stop()` 先 cancel/close 再结束子进程、初始化失败子进程清理、`usagePollSeconds: 0` 启动不自动查询、用量压力档/建议字段。测试覆盖见 `docs/COMPATIBILITY.md`。
- 已做隔离 profile 安装验证：临时 `DSH_HOME` 下 `dsh plugin --profile verify add link:...dsh-kimi-bridge` 安装 `dsh-use-kimi 0.4.0` 成功，`dsh --profile verify --dump-config` 解析到 `dsh-use-kimi` 条目（临时目录已清理）；未启动真实 Web 界面验证。
- 文档：`README.md`、`README.en.md`、`docs/{DETAIL,ARCHITECTURE,COMPATIBILITY}.md`、`docs/GUIDE.html` 已按 v0.4.0 重写；`CHANGELOG.md` 增加 0.4.0 条目。按复审删除过时的 `screenshots.json` 与旧 KAP 截图 `docs/images/panel.png`；`lib/acp.js` 的 `resolveKimiBin` 已实现 README 承诺的 `KIMI_CODE_HOME/bin` 查找；`lib/usage.js` 现在产出 `pressure` / `suggestion` 字段并在面板用量条显示压力档。
- 清理：`C:\Users\xushe\Documents\CCprojects\DshUseKimi\tmp\` 下探测脚本已删除（方案文档保留在 `DshUseKimi\`）。
- 待办：真实 DSH 0.4 Web 加载验证（未做）；真实 `kimi acp` 端到端复测（上次通过后曾遇账号级 20 分钟并发限制，后恢复）；标签/Release；profile 依赖更新；Kimi 最终评审。

## 历史记录（2026-12-31，0.2.4）

- v0.2.4 为 KAP 架构最后一版：DSH 0.4.0-rc.2 兼容性修复、`engines.dsh` 放宽、GitHub Release 已发布（`dsh-use-kimi-0.2.4.tgz` + `SHA256SUMS.txt`），web profile 依赖指向该 tgz。v0.4.0 将替换这些能力，不再维护 KAP 会话面板。

## 待回馈中央

- 无。
