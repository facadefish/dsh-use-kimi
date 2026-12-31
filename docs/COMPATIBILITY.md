# DSH 兼容性记录 · dsh-use-kimi

## v0.5.0（2027-01-01）

- **声明范围不变**：`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`，`engines.node = ">=20"`；未新增 DSH API 依赖。
- **本仓验证**（零外部额度）：`npm test` 87/87 通过（按文件：`manager.test.mjs` 25、`v041-review.test.mjs` 20、`kap.test.mjs` 13、`selfcheck.test.mjs` 10、`install.test.mjs` 6、`client-contract.test.mjs` 5、`manifest.test.mjs` 5、`parallel.test.mjs` 2、`plugin-smoke.test.mjs` 1）——覆盖 7 项只读自检、JSON 形态 token 脱敏、ACP 错误 data 脱敏、facts 递归脱敏（成功响应含 token）、坏 bin 隔离、`initialize` 超时回收、非法 settings 不改写、Windows 进程树回收（含 `--version` 派生孙进程与 stop 600ms 窗口）、KAP 默认禁用不探测、`session/load` 导入且回放含 user/agent/tool、重复导入幂等、load 失败回滚且无 `session/new`、导入成功前不可见、并发导入共享、回放 `messageId`/完整载荷 UTF-8 字节上限（含元数据与旧持久化回放读取出口复裁）、安装器命令构建与真实 `.cmd` 执行（含带空格路径与缺失 profile 拒绝）、同会话双线程并发、SSE 会话隔离，以及客户端/路由契约。
- **KAP 只读边界**：仅当设置 `kapContinuationEnabled: true` 时才读取本机 `kimi web` 实例与 OAuth token；导入只通过 KAP 只读接口 `GET /api/v1/sessions`、`GET /api/v1/sessions/<id>` 读取会话元数据，然后调用 ACP `session/load` 恢复原会话并接收回放；不向 KAP 发 prompt、不写 KAP、不自动启动 `kimi web`。本机 Kimi 2.11.1 实测的是 KAP 只读接口与 ACP `session/load` 的回放行为；零额度自动化用 `tests/fake-kimi.mjs` 覆盖。关闭时所有 `/kimi/api/kap/*` 路由返回 `disabled`。
- **真实 DSH Web 验收**：B1/B2 面板（诊断卡片、KAP 开关、KAP 会话列表/导入、回放条）已用 `tests/fake-kimi.mjs` 在隔离 DSH 0.4.0-rc.2 Web 中验证；真实 `kimi acp` prompt 仍受本机账号级并发限制影响（`provider.auth_error: Concurrency limit triggered`），待账号恢复后复验真实 Kimi 任务。

## v0.4.1（2027-01-01）

- **声明范围不变**：`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`，`engines.node = ">=20"`；未新增 DSH API 依赖，仍只用 v0.4.0 已核对的 `ctx.tools.register` / `webServer` / `sessions` 与右侧栏 slot API。
- **本仓验证**（零外部额度）：`npm test` 52/52 通过——新增 `kimi_followup` 同线程追问与跨会话隔离、忙碌排队信息、重发 `rootTaskId`/`revision`、线程配置在线切换 + 未知模型拒绝 + 部分失败回滚、忙碌时只保存期望值并在下个任务生效、工具轨迹乱序合并/截断/预算，以及四轮复审回归：模型侧渲染与 `execute()` 暴露队列/忙碌/超时并以当前状态为准、终态工具不被迟到 pending 降级、驱逐 tombstone 仅对终态工具生效且非终态驱逐后可接收完成更新、`seenByOtherTask`/`belongsToBackground` 检查 `evictedTools`、无活动任务的后台更新同样忽略已完成任务 tombstone（`applyBackgroundUpdate`）、已持久化工具加载时重新限额单项 `content`、旧存储中的中文省略文案清理与 `omittedCount` 回填保持幂等、未知内容类型与超大单项内容的预算硬上限、聚合省略计数单调、`tools` 全量广播、旧 `resendOf` 链归并为同一 `rootTaskId` 家族且已有家族幂等保留、评审者行独立静态 seam、中英词典 key 一致与错误提示/评审者行使用主题变量、省略标记文案走 locale、开始页 guide 入口，以及 manifest 版本/六工具/客户端契约（详情、复制、截断、实际生效与待生效、回滚提示）断言。
- **与 v0.4.0 的环境兼容性结论一致**；`kimi acp` 的 `session/set_config_option` 回读语义、会话隔离等未变化。DSH 0.4 MCP 导入（`~/.kimi-code/mcp.json`）与插件仍无功能耦合。
- **真实 DSH 0.4.0-rc.2 Web 隔离验收**（2027-01-01 01:10–01:30，独立 `DSH_HOME`/`DSH_USE_KIMI_HOME` + 3099 端口）：用 `tests/fake-kimi.mjs` 作为 ACP 后端在真实浏览器逐项验证 v0.4.1 面板——「开始」页 guide 卡片打开面板、额度条、线程/任务卡、底部追问、模型下拉在线生效回读、工具详情展开/复制、真实 `session/request_permission` 审批卡拒绝、编辑重发（新任务 `重发 v2`，原任务不动）。同一窗口真实 `kimi acp` 的 prompt 被账号级并发限制拒绝（`provider.auth_error: Concurrency limit triggered`，`kimi -p` 同报），待账号恢复后复验真实 Kimi 任务。

## v0.4.0（2026-12-31）

- **声明范围**：`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`，`engines.node = ">=20"`。
  - 0.4.0-rc.2 是本次验证的基线（源码 checkout `C:\Users\xushe\Documents\sources\deepseek-harness-0.4`，版本 `0.4.0-rc.2`）。
  - 旧版 v0.2.4 的 `>=0.2.2-rc.5` 范围来自 KAP 架构；ACP 版使用 DSH 0.4 右侧栏 tab/slot API 与 `tools`/`webServer`/`sessions` 服务，不再宣称兼容 0.2/0.3。
- **Host API 核对**（0.4.0-rc.2 源码）：
  - `ctx.tools.register({ name, description, parameters, output:{schema, render}, execute(args, exec) })`；`exec.agent.id` 是调用方 DSH 会话 id。
  - `ctx.webServer.register({ kind: 'prefix', path: '/kimi/api', handler })` 返回 disposer。
  - `ctx.sessions` 为 `SessionStore extends Service`（`packages/core/session-store/src/index.ts`），`get(id)` 返回会话接口，取 `header.cwd`。
  - `ctx.effect(fn)` 注册生命周期 disposer。
- **Client API 核对**（0.4.0-rc.2 源码）：
  - `ctx.sidebarRightTabs.register({ id: 'dsh-use-kimi', kind: 'kimi-collaboration', priority: 'extension', title: () => ... })`；tab slot 名 `sidebar.right.pane.tab` 与 `sidebar.right.pane.tab.title`，slot 的 `key` 取注册定义的 **`id`**（不是 `kind`）。
  - `ctx.slots.inject(slotName, callback)`（`packages/client/ui-renderer/src/client/registry.ts`）内部已经用 `ctx.effect` 包装并返回幂等 disposer；`ctx.slots.register({ name, key, locale, ... }, Component)`。
  - `ctx.locale.register(ns, { zh, en })` 同时支持 `(ns, dicts)` 与 `(ns, 'zh', dict)`（`packages/client/locale/src/client/index.ts`）。
  - `ctx.sidebarRight.mounted` 是 `ObservableSnapshot<SessionId|undefined>`；`openTab(kind, { params })` 只作用于当前屏幕会话。
  - 面板组件通过 slot props 取 `sessionId`，通过 `useTabInfo()` 取 `tab.navigation.params`。
- **manifest / bundle**：
  - `dsh.client.inject` 保留 `@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-sidebar-right`；`dsh.client.platform = 'web'`。
  - 无任何 `@deepseek-ai/*` 运行时依赖；`client.js` 由 `window.__ModuleLoader__` 注入 `react` 与服务。
- **本仓验证**（零外部额度）：
  - `npm test` 28/28 通过：假 `kimi acp`（`tests/fake-kimi.mjs`）驱动真实 `lib/manager.js` + `lib/acp.js`，覆盖 handoff、审批挂起/批准/拒绝/取消、模型侧审批字段剥离、模型传 `mode` 拒绝、模式回读失败、恢复与回退、回放/后台/迟到更新隔离（含后台消息在下一任务启动后继续分片仍归后台）、空闲回收、SSE 会话隔离与面板 token、无 Origin/无 token 审批被拒、初始化失败子进程清理、线程选择/重命名/删除/活动任务保护、`usagePollSeconds: 0` 启动不自动查询、客户端源码契约（过期响应丢弃、每次 SSE 连接前清空旧 token）、`stop()` 先 cancel/close 再结束子进程、`manifest 校验`、`index.js` 冒烟（路由 + 5 工具 + 跨源 403 + 设置更新）。（v0.4.1 起为 6 工具、52 项。）
  - 真实 `kimi acp`（2.x）手测记录：`initialize`/`session/new`/`session/set_mode`/`session/set_config_option`/`session/prompt` 通；`default` 模式写文件触发 `session/request_permission`（options `approve_once`/`approve_always`/`reject`，`toolCall` 含 title/kind/content/rawInput/locations），`allow_once` 后写入成功；Bash `echo` 在 `default` 下直接执行；`session/list` 会列出其它客户端创建的会话（插件不展示）。
- **真实 DSH 0.4.0-rc.2 Web 验证**（2026-12-31 18:57–19:06，隔离 `DSH_HOME`/`DSH_USE_KIMI_HOME` 与 3099 端口）：右侧栏 tab 打开、任务提交与自动展开、额度条、`default` 模式真实 `session/request_permission` 审批卡出现/拒绝、拒绝后继续同线程追问、面板 token 持久化等均已实际走通（详见仓库 `NOTES.md`）。v0.4.1 的面板 UI 改动已在真实 DSH 0.4.0-rc.2 Web 中逐项验证（2027-01-01 01:10–01:30，见上）。

## 已知兼容性风险

1. `session/new` 继承的当前模式在实机是 `auto`；插件已强制 `set_mode('default')` 并回读校验，若 Kimi 未来移除手动模式选项会 fail closed（任务失败并提示）。
2. DSH 0.4 若在后续 rc 调整 sidebar-right slot 名称或 `sidebarRightTabs.register` 签名，`client.js` 需要同步更新。
3. `kimi acp` 属于 Kimi Code 客户端能力；不同 Kimi Code 版本对 `session/resume`、`set_config_option`、权限 options 的字段可能有差异，出现问题请保留 `~/.kimi-code/logs` 与本次任务记录。
4. 本机 2026-12-31 与 2027-01-01 凌晨两度出现账号级 `auth_error: Concurrency limit triggered`（`kimi acp` prompt 与 `kimi -p` 同报，KAP 网页仍可用），首次约 20 分钟后恢复；触发原因未确认，可能多客户端并发导致。插件侧会如实把该错误显示为任务失败并保留 `重试`，不会静默吞掉或误报成功。
