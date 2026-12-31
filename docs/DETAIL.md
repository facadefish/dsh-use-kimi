# Kimi 协同台 · 详细说明（v0.5.0）

`dsh-use-kimi` 把本机 **Kimi Code** 作为副服务和评审模型接入 DeepSeek Harness（DSH ≥ 0.4.0-rc.2）。主通道是 **ACP**（`kimi acp` 子进程）；KAP（`kimi web`）是可选能力：只读额度来源 + 可选的显式会话导入（导入后仍走 ACP `session/load` 续接）。

> 第一次使用请看配套的[使用说明书](GUIDE.html)：生活类比、编号步骤、CSS 线框图、判断题自测。

## 它解决什么

- **派得出去**：DSH 主 Agent 用 `kimi_handoff` 把方案/成果交给 Kimi、用 `kimi_followup` 在同一线程继续追问，不把 Kimi 接成 DSH 主模型。
- **看得清楚**：右侧「Kimi 协同」面板按任务展示"交出的内容 → 进度 → 返回结果"，可展开、复制、编辑重发。
- **管得住审批**：Kimi 请求权限时，审批卡只出现在侧栏；主 Agent 没有任何审批工具。
- **算得清额度**：用量条显示 5 小时/7 天已用比例、重置时间、压力档；离线显示不可用。

## 连接方式（Host 侧）

### ACP 主通道（`lib/acp.js`）

1. 每个协同线程按需启动一个 `kimi acp` 子进程（cwd = 线程工作目录；`kimiBin` 或环境变量 `KIMI_ACP_BIN` 可覆盖可执行文件）。
2. JSON-RPC 2.0 over stdio，按行分隔 JSON：
   - 客户端 → Kimi：`initialize`、`session/new`、`session/resume`、`session/set_mode`、`session/set_config_option`、`session/prompt`、`session/cancel`（通知）、`session/close`。
   - Kimi → 客户端（反向请求）：`fs/read_text_file`、`fs/write_text_file`、`terminal/*`、`session/request_permission`。
   - Kimi → 客户端（通知）：`session/update`，事件类型含 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`、`plan`、`current_mode_update`、`config_option_update`、`available_commands_update`、`session_info_update`、`usage_update`。
3. 新线程创建流程：`session/new` → 显式 `session/set_mode` 设为 `default` → 回读 `modes.currentModeId`/`configOptions` 校验 cwd 与模式 → 才允许发 prompt。读回不一致直接失败（fail closed）。
4. 空闲回收：线程空闲超过 `idleMinutes` 后结束子进程；插件停止/卸载时结束子进程树（Windows 用 `taskkill /T /F`）。
5. 重启恢复：普通本地线程从本地记录读到 `acpSessionId` 后尝试 `session/resume`，失败才新建会话并在时间线提示"已开启新的 Kimi 会话"；KAP 导入线程失败时**不得**新建替代会话，必须报错并保留原上下文（任务错误详情 `reason:'resume_failed'`）。

### 线程与任务（`lib/threads.js` + `lib/manager.js`）

- 存储位置：`~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json`（可用 `DSH_USE_KIMI_HOME` 改根目录）。
- 每个 DSH 会话一个文件，内含 `activeThreadId` 与 `threads[]`；每个线程记录 `id`、`title`、`acpSessionId`、`cwd`、`config`（model/thinking/mode）、`status`、`tasks[]`。
- 任务记录：`taskId`、`threadId`、`kind`（`handoff`/`followup`）、`title`、`prompt`（实际发给 Kimi 的拼装文本）、`context`、`source`（`agent`/`panel`）、`status`（`queued`/`running`/`waiting_permission`/`completed`/`failed`/`cancelled`/`interrupted`）、`attempt`、`attempts[]`、`rootTaskId`、`revision`、`resendOf`、时间戳、`resultText`、`thinkingText`、`tools[]`、`plan[]`、`permission`、`error`、`stopReason`、`usage`。
- 同一线程内任务串行（排队），不同线程各自拥有 ACP 子进程；主 Agent 工具始终绑定调用方 DSH 会话 `exec.agent.id`，不能跨会话读取。
- 停止（`cancelTask`）/重试（`retryTask`）/重发（`resendTask`）：取消只发 `session/cancel` 并结算该回合；重试复用同一任务并把 `attempt` 加一（每次执行写入 `attempts[]`）；重发生成一个新任务（`resendOf` 指向被重发任务，继承同一 `rootTaskId`，`revision` 递增），不改写已发送历史。
- 线程配置：`thread.config` 是期望值，`thread.configOptions`/`thread.modes` 是 Kimi 回读的实际值。空闲且 ACP 在线时切换模型/思考/模式会立即应用并逐项回读；任一项失败（含“接受但回读不一致”）按切换前实际值回滚并返回 `{expected, actual, rollback}`；忙碌或 ACP 未启动时只保存期望值，下个任务开始前再应用。
- 工具轨迹：按 `toolCallId` 合并乱序的 `tool_call`/`tool_call_update`，后续状态更新不清空先前输入/输出；输入文本上限 16000 字符、输出文本上限 8000 字符、输出 JSON 上限 32000 字符、单任务工具文本总预算 160000 字符，超限截断并标记，最旧工具详情先省略。

### 工具（`lib/tools.js`）

仅六个：`kimi_handoff`、`kimi_followup`、`kimi_status`、`kimi_wait`、`kimi_cancel`、`kimi_usage`。细节见 README「六个工具」。

- 没有审批应答工具；审批只能由面板 `POST /kimi/api/permissions/<id>/resolve` 触发（同源 `Origin` + 该 SSE 连接签发并按会话绑定的 `x-kimi-panel-token`）；模型侧工具视图不返回审批 id/options。该 token 对任何已通过 DSH Web 鉴权并能打开同会话 SSE 流的调用方可见，因此它是同源/跨会话/工具层防护，不是独立的用户身份认证。
- `kimi_handoff` 只创建新的交办任务，不再暴露 `kind` 参数；同线程追问必须用 `kimi_followup(taskId, prompt)`——它只在该任务所属的当前 DSH 会话线程里追加，不新建线程、不拼装 `## 任务` 外壳、不能覆盖模型/思考/模式；线程忙时任务保持 `queued` 并返回 `busy`/`blockedByTaskId`/`queuePosition`。
- 没有 `kimi_sessions`：模型侧不提供其它 Kimi Code 会话的列表/读取工具。面板在用户显式开启 `kapContinuationEnabled` 后有一个只读 KAP 会话选择器（只读元数据 + ACP `session/load` 导入），这是唯一的例外。
- `kimi_wait` 超时返回 `timedOut: true`，不把任务标成失败。

### 权限与审批

- 审批请求来自 ACP `session/request_permission`：`{sessionId, toolCall:{toolCallId, title, kind, status, rawInput, content, locations}, options:[{optionId, name, kind}]}`。
- 面板按钮按 `options[].kind`（`allow_once`/`allow_always`/`reject_once`/`reject_always`）区分样式，点选任意选项（包括拒绝）都回传**原始 `optionId`**：`{outcome:{outcome:'selected', optionId}}`；只有任务取消/插件停止/显式 `outcome:'cancel'` 才回 `{outcome:{outcome:'cancelled'}}`。
- 等待审批时任务状态为 `waiting_permission`，不会自动放行；任务取消或插件停止时所有待处理审批回 `cancelled`。
- 运行模式：`default`（手动审批，默认）、`plan`、`auto`、`yolo`。`auto`/`yolo` 仅在用户显式选择后生效，面板显示风险提示。
- 实测提示：`default` 模式下 Kimi 对写文件会发审批请求，但对部分安全 Bash 命令（如 `echo`）可能直接执行——这是 Kimi 自身权限规则，插件不改变它。

### 金额/额度（`lib/usage.js`）

1. 读取 `~/.kimi-code/server.token`（或 `KIMI_CODE_HOME` 对应目录）与运行中的 `kimi web` 实例（`server/instances/*.json`）。
2. 带 token 在 Host 进程内请求 loopback 的只读 OAuth 接口（usage / userinfo），得到 5h/7d 窗口、重置时间、压力档与建议。
3. 没有运行中的 `kimi web` 或 401/未登录时返回 `available:false` + 原因；**不会自动拉起 `kimi web`**，不写 token 到前端/SSE/任务存储/工具输出。
4. 轮询间隔 `usagePollSeconds`（0 = 只手动刷新）；缓存带 `fetchedAt` 与 stale 标记。

## 面板（`client.js`）

- **打开方式**：右侧栏 tab「Kimi 协同」（`sidebarRightTabs.register({id:'dsh-use-kimi', kind:'kimi-collaboration'})` + slot `sidebar.right.pane.tab`）；主 Agent 提交任务时若当前正看着该会话，会自动 `openTab` 并定位到最新任务。
- **顶栏**：连接状态点 + 刷新 / 设置；用量条（5h、7d、按月、账号、刷新）；线程切换 + 新建；模型/思考/模式下拉；设置区（`kimiBin`、默认模型/思考/模式、默认 cwd、空闲回收、用量轮询）。
- **协同清单**：按任务分组的卡片，显示状态徽标（排队中/进行中/等待授权/已完成/失败/已取消/已中断）、版本/执行次数标签（`重发 vN`、`第 N 次执行`）、可折叠的"交给 Kimi 的内容"（含可编辑后重新发送）、Kimi 思考摘要与工具调用（可展开查看输入/输出/位置、截断标记、复制）、返回结果（Markdown 纯文本渲染，可复制）、错误与结束原因、耗时。
- **配置显示**：顶栏同时显示“实际生效”（来自 Kimi 回读）与“待生效（下一次任务应用）”；切换失败时展示期望值、实际值与是否回滚。
- **审批卡**：显示 `toolCall.title`、命令/文件变更/路径，按钮来自 `options`，点选后回传 `optionId`；可取消任务。
- **底部输入框**：直接给当前线程发消息/追问（`POST /kimi/api/tasks`）；`Ctrl+Enter` 发送。
- 面板数据经同源 `/kimi/api/*`；事件流经 `GET /kimi/api/events`（SSE）。

## 同源路由（`lib/routes.js`）

前缀 `/kimi/api`，检查请求 Origin（跨源返回 403；写操作缺 Origin 也返回 403），请求体上限 1 MB；SSE 按 `sessionId` 隔离投递。

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/state?sessionId=...&threadId=...` | 面板状态：线程、任务、审批、连接、用量、设置 |
| GET/POST | `/settings` | 读取/更新设置 |
| GET | `/usage?refresh=1` | 只读额度快照 |
| GET | `/events` | SSE 事件流（`task`、`delta`、`tool`、`plan`、`threads`、`thread`、`state`、`usage`、`settings`、`notice` 等） |
| GET/POST | `/threads`、`/threads/:id/select\|rename\|delete\|config` | 线程管理（新建/切换/重命名/删除/配置） |
| GET/POST | `/tasks`、`/tasks/:id`、`/tasks/:id/cancel\|retry\|resend` | 任务提交/查询/停止/重试/重发（`retry` 复用任务递增 attempt；`resend` 生成新任务并递增 revision；`followup` 为同线程追问） |
| POST | `/permissions/:id/resolve` | 审批应答（`sessionId` + `optionId` 或 `outcome`） |

## 配置与数据文件

| 路径 | 内容 |
| :--- | :--- |
| `~/.dsh/dsh-use-kimi/settings.json` | 插件设置（见 README 配置表）；旧位置 `~/.dsh/kimi-bridge/settings.json` 只读兜底 |
| `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json` | 该 DSH 会话的线程、任务、尝试记录 |
| `~/.kimi-code/`（或 `KIMI_CODE_HOME`） | Kimi 自己的会话、配置、登录凭据（插件不改写，仅读取运行中实例的 token 做只读额度请求） |

## 隐私与数据

- 线程、任务、设置都在本机；插件不新增遥测或云同步。
- prompt、附加上下文、文件内容和工具结果会按 Kimi 模型服务请求发送给 Kimi，这是 Kimi 服务本身的行为。
- 本机 Kimi Code 的会话文件是本地文件，不会出现在其它机器的 Kimi Web；Kimi Work 的 Chat 同步与 Remote Control 是另外的云功能，与本插件无关。
- 插件不读取 Kimi 的会话文件来展示全部会话；Kimi 的会话保存在本机 `~/.kimi-code/sessions`，插件只维护自己的线程映射。

## 兼容性

- `engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`；右侧栏 tab 依赖 DSH 0.4 API，不对旧版降级。详见 [COMPATIBILITY.md](COMPATIBILITY.md)。

## 与 DSH 0.4 MCP 导入的关系

DSH 0.4 的 Connectors 可以从 `~/.kimi-code/mcp.json` 只读导入 MCP 服务器；这与插件无功能耦合：插件不读取/不修改该文件，默认 `mcpServers: []`，不把 DSH 的 MCP 转发给 Kimi。若用户在两边启用了同一个 stdio MCP 服务器，可能出现重复实例与资源争用，需自行留意；自定义 `KIMI_CODE_HOME` 时 DSH 导入与插件需保持一致。

## 隐私/安全 FAQ

- **为什么没有 `kimi_approve` 工具？** 审批必须由人决定；模型即使被诱导也无法替用户放行。
- **`auto`/`yolo` 会怎样？** 由用户显式切换后才生效，可能自动批准更多操作，面板会显示风险提示。
- **旧版 v0.2.x 能力去哪了？** KAP 会话浏览、自动拉起 `kimi web`、`kimi_approve`/`kimi_reply`/`kimi_sessions` 工具已移除；跨端续聊在 v0.5.0 已提供，默认关闭。
