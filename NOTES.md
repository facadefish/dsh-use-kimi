# NOTES

状态：`0.5.0` 已完成并通过 Kimi 最终复审（PASS，静态复核提交 `ecaa950`）——v0.4.1 已收口（多轮复审 PASS，提交链至 `acc5f7b`）；v0.5.0 完成 B1「诊断与自检」（`GET /kimi/api/selfcheck` 7 项只读检查 + 面板卡片）与 B2「KAP 可选续接」（默认关闭，显式开启后只读列出本机 `kimi web` 会话并导入为协同线程；必须 `session/load` 成功回放，失败回滚，绝不 `session/new` 新建替代），并完成安装器与同会话并行线程。`npm test` 87/87 通过；提交链 `e6f49e4` → `b18aeb1` → `d5e3b0c` → `ecaa950`（最终复审修复：facts 递归脱敏、完整回放载荷字节上限、旧持久化回放读取出口复裁、进程树回收、Windows 安装器执行、文档口径）。v0.4.0/v0.4.1 已推送（`44af76f`、`acc5f7b`）；v0.5.0 尚未打标签 / 发布 Release / 更新当前 web profile 依赖。
目标：把本机 Kimi Code 作为副服务和评审模型接入 DSH（ACP `kimi acp` 子进程），右侧「Kimi 协同」清单展示交给 Kimi 什么、进度与返回结果，侧栏审批/追问/编辑重发/看额度；不接 DSH 主模型、不浏览全部 Kimi Code 会话。
下次：1) 交 Kimi 最终复审本轮修复并取得 PASS；2) 复审 PASS 后提交并推送；3) 打标签 / GitHub Release 并更新 web profile 依赖；4) 账号并发限制恢复后补真实 `kimi acp` 端到端复验（隔离 `DSH_HOME`）。
技能：无
最后决定：ACP（`kimi acp` 子进程）为主通道，KAP 仅可选的只读额度来源 + 可选显式会话导入，不自动拉起 `kimi web`；KAP 导入必须成功 `session/load` 并接收回放，失败回滚且绝不 `session/new` 新建替代；不暴露审批工具（审批只走同源面板路由 `POST /kimi/api/permissions/:id/resolve`）；主 Agent 工具 6 个：`kimi_handoff`/`kimi_followup`/`kimi_status`/`kimi_wait`/`kimi_cancel`/`kimi_usage`；默认模式显式 `session/set_mode('default')` 并回读，不一致 fail closed，`auto`/`yolo` 仅用户明确切换；线程配置在线切换需逐项回读、部分失败回滚，忙碌/离线仅存期望值下次生效；线程/任务存 `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json`，设置存 `~/.dsh/dsh-use-kimi/settings.json`（`DSH_USE_KIMI_HOME` 可覆盖，旧 KAP 键忽略）；`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`；自实现 ACP 客户端保持零第三方依赖，客户端无 JSX 无构建；不做 DSH MCP 转发给 Kimi。
更新日期：2027-01-01

## 历史状态（0.4.1 已收口）

- v0.4.1 改动（相对 `44af76f`，提交链 `39bbf35` → `a01b7f5` → `a42e943` → `d06c14c` → `acc5f7b`）：`lib/threads.js`（工具轨迹详情/乱序合并/终态粘住/截断预算硬上限、超大单项内容兜底、驱逐 tombstone、`omittedCount` 跨轮累加、`rootTaskId`/`revision`/`resendOf` 家族仅对缺失字段的旧链重建、输入更新保留原 rawInput、后台工具列表同一迁移/预算路径）、`lib/manager.js`（`kimi_followup` 同线程追加与排队、`queueInfoForTask` 按当前状态计算队列、`updateThreadConfig` 在线事务/回读/回滚/忙碌只存期望值、`taskView` 增补字段、`resendTask` revision、预算清理广播 `tools` 全量列表）、`lib/routes.js`（`fail()` 透传 `err.details`）、`lib/tools.js`（六工具，`kimi_handoff` 去 `kind`，`kimi_followup` 新工具，`kimi_status` 更完整、模型侧渲染与 `execute()` 按当前状态暴露队列/忙碌/超时且不泄露审批字段）、`client.js`（工具详情展开+复制+省略/截断提示、`tools` 事件刷新、配置实际/待生效/回滚提示、重发/尝试标签、评审者行独立静态 seam、时间/压力/按钮/错误提示全走 locale 词典、省略计数标记按 locale 渲染、评审者行与错误提示用主题变量无 hex 回退）、`tests/*`（六轮复审后共 57 项，含 v0.5.0 B1 自检）、`package.json`（0.4.1）、README/README.en/docs/CHANGELOG/COMPATIBILITY/GUIDE 同步。
- 验证：`npm test` 45/45（2027-01-01 01:13）→ 第三轮修复后 50/50（01:32）→ 第四轮修复后 52/52（01:45）；`node --check` 通过。
- Kimi 评审（首轮 2027-01-01 00:3x FAIL）：S1 模型侧渲染缺队列/忙碌/超时、S2 迟到 `tool_call(pending)` 降级终态、S3 预算可被未知 `content` 类型绕过且清理未广播、S4 旧 `resendOf` 链家族各算各的、S5 评审者标签硬塞配置区、D1 客户端残留硬编码中文与错误色、D2 文档五处不一致。首轮修复提交 `a01b7f5`。
- Kimi 第二轮评审（2027-01-01 00:5x FAIL）：S1 用旧 `busy` 导致等待后仍显示排队、handoff/wait 无队列元数据；S2 驱逐后迟到 tool_call 可复活；S3 超大单项 content 可绕过上限、聚合省略计数重置、中文写入持久化；S4 无条件重建已有合法家族；D1 评审者行/错误提示 hex 回退与中文 copy；D2 CHANGELOG/CONTRIBUTING/NOTES 过时。已全部修复并补 5 项回归（共 45 项），提交 `a42e943`；文档已按 D2 逐条核对。
- Kimi 第三轮复审（turn #6 因账号并发限制中断）：指出 4 处边界问题——(1) `seenByOtherTask`/`belongsToBackground` 未检查 `evictedTools`，旧任务只剩 tombstone 时迟到 pending 会进入下一任务；(2) 非终态工具也被写 tombstone 会吞掉正常完成更新（`normalizeStore` 亦未过滤非终态条目）；(3) 已持久化的 v0.4.1 工具加载时未重新限制单项 `content` 上限；(4) `.duk-config-hint` 背景仍用 `rgba` 硬编码。已全部修复：仅终态驱逐留 tombstone、归属检查含 `evictedTools`、`capContent` 抽公共并在 `migrateLegacyTool` 重限额、提示框改主题变量边框；补 4 项回归（共 50 项）。
- S6 真实 DSH 0.4.0-rc.2 Web 隔离验收（2027-01-01 01:10–01:30，独立 `DSH_HOME`/`DSH_USE_KIMI_HOME` + 3099 端口）：发现并修复「开始」页缺少 Kimi 协同入口（加 `guide` 卡片，中英双语）；用 `tests/fake-kimi.mjs` 作为 ACP 后端在真实浏览器逐项验证开始页卡片打开、额度条、线程/任务卡、底部追问、模型下拉在线生效、工具详情展开/复制、审批卡拒绝、编辑重发（`重发 v2`）全部通过。同期真实 `kimi acp` prompt 仍被账号级并发限制拒绝（`provider.auth_error: Concurrency limit triggered`，`kimi -p` 同报），已如实写入 COMPATIBILITY 风险 4，待恢复后复验真实任务。
- 第四轮 Kimi 复审（2027-01-01 01:4x FAIL，针对 `d06c14c`）：剩 S2 后台归属（无活动任务时后台更新未检查任意已完成任务的 `evictedTools`）与 S3 旧存储中文省略文案迁移（旧 v0.4.1 持久化的 `contentText` 后缀/标记 `title` 未在加载时清理）两项必修，以及 D2 文档旧口径（GUIDE/COMPATIBILITY/NOTES）。已修复：`applyBackgroundUpdate` 对每个任务检查 `evictedTools`；`migrateLegacyTool` 经 `sanitizeLegacyOmission` 移除旧中文省略后缀/标记标题并回填 `omittedCount`（幂等）；补 2 项回归（共 52 项）；GUIDE/COMPATIBILITY/CHANGELOG/NOTES 状态同步。
- 下一步：v0.5.0 开发中（B1 诊断/自检已完成待提交；B2 跨会话端到端协同、安装/升级引导待做，按 `改造方案-v0.5-ACP主线与协同侧栏.md`）；完成后统一升版本、发布/更新 profile。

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
