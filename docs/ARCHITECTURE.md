# 架构说明（v0.5.0）

## 总览

```
┌──────────────────────────── 浏览器（DSH Web） ────────────────────────────┐
│  client.js  ──「Kimi 协同」右侧栏 tab（slot sidebar.right.pane.tab）       │
│     │  GET /kimi/api/state、/events (SSE)   POST /tasks、/permissions      │
└─────┼──────────────────────────────────────────────────────────────────────┘
      │ 同源 fetch（Origin 校验）
┌─────▼──────────────────────────── DSH Host（Cordis 插件 dsh-use-kimi）────┐
│  index.js  apply(ctx)                                                      │
│   ├─ routes.js   /kimi/api/* 前缀路由 ──▶ manager                          │
│   ├─ tools.js    ctx.tools.register × 6（handoff/followup/status/wait/cancel/usage）│
│   └─ manager.js  线程/任务状态机、队列、审批、SSE 广播、空闲回收            │
│        ├─ threads.js  ~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json 读写  │
│        ├─ acp.js      spawn `kimi acp`，JSON-RPC over stdio，反向 RPC 处理   │
│        ├─ usage.js    读取本机运行中 kimi web 的只读 OAuth 接口             │
│        ├─ kap.js      可选：只读列出/导入本机 kimi web 的 KAP 会话           │
│        └─ settings.js ~/.dsh/dsh-use-kimi/settings.json                     │
└──────────────────────────────────────┬─────────────────────────────────────┘
                                       │ stdio JSON-RPC (ACP)
                                       ▼
                                kimi acp 子进程（每线程一个，按需启动）
                                       │ HTTPS
                                       ▼
                                Kimi 模型服务（含权限规则）
```

## 模块职责

| 文件 | 职责 | 关键点 |
| :--- | :--- | :--- |
| `index.js` | Cordis 入口；`name='dsh-use-kimi'`，`inject=['webServer','tools','sessions']`；创建 manager，`ctx.effect` 管理 start/stop、路由、工具 | 不导出 Config（零依赖），设置走自己的文件 |
| `lib/acp.js` | 最小 ACP 客户端：初始化握手、JSON-RPC 请求/通知、反向请求处理、进程生命周期 | Windows `.cmd` 经 `cmd.exe /d /s /c` 启动；退出/超时/解析错误使待决请求失败并回调 `onExit`；`session/request_permission` 交给上层挂起 |
| `lib/manager.js` | 领域核心：会话状态（按 DSH 会话懒加载）、线程增删改选、任务排队与执行、等待器、审批挂起与结算、SSE 广播、空闲回收、工具调用辅助 | 同一线程串行；任务状态机 `queued → running → completed/failed/cancelled/interrupted`，`waiting_permission` 挂在运行任务上；重启把残留 `running` 置 `interrupted` |
| `lib/threads.js` | 线程/任务持久化与纯函数视图（`persist`、`startAttempt`、`applySessionUpdate` 等） | 文件按 `dshSessionId` 分文件；原子写（临时文件 + rename）；保留最近若干线程/任务 |
| `lib/settings.js` | 设置规范化、读取/保存/局部更新 | `ACP_MODES`/`THINKING_LEVELS` 白名单；旧 KAP 键忽略；`DSH_USE_KIMI_HOME` 覆盖根目录；旧位置回退 |
| `lib/usage.js` | 只读额度查询与轮询缓存 | 不写 token、不拉起 `kimi web`；不可用时 `available:false` + reason；stale 标记 |
| `lib/kap.js` | 可选的 KAP 会话只读访问 | 仅在 `kapContinuationEnabled` 时发现本机实例并读 token；`sessions/list`、`sessions/get`；绝不向 KAP 发 prompt、不自动拉起 `kimi web` |
| `lib/routes.js` | `/kimi/api/*` 请求解析、JSON 响应、Origin 校验、路由分发 | 前缀 `register({kind:'prefix', path:'/kimi/api'})`；SSE 订阅集合 |
| `lib/tools.js` | 六个工具定义（参数 schema、输出渲染、执行） | 一律 `exec.agent.id` 绑定会话；`kimi_followup` 在同一线程/ACP 会话内追加且不能覆盖配置；无审批工具 |
| `client.js` | 右侧栏 tab 与面板 UI | 无 JSX/构建：`React.createElement` + 模板 CSS；`location.hash` 无关；监听 SSE 刷新任务卡 |
| `locale/zh.json`、`locale/en.json` | 插件市场元信息（名称/描述） | 文案版本与 package.json 一致 |
| `cordis.patch.yml` | 插件 bundle 的 Cordis 补丁（注入/启用） | — |

## 数据流

### 一次 `kimi_handoff`（默认异步）

1. 工具 `execute(args, exec)` → `manager.submitTask(exec.agent.id, {...})`。
2. `manager` 加载/创建该 DSH 会话状态与当前线程；无 cwd 时按 `ctx.sessions.get(dshSessionId)?.header.cwd` → `defaultCwd` → `process.cwd()` 解析。
3. 任务入线程队列（`queued`），`pump()` 在空闲时启动：
   - 无 ACP 客户端则 `ensureClient`：`new AcpClient(...)` → `start()`（`initialize` + spawn）→ `session/new`（或 `session/resume`）→ `session/set_mode('default')` → 校验 → 应用线程 config（model/thinking/mode 覆盖，若指定）。
   - `startAttempt` 记录尝试；发送 `session/prompt`（任务 prompt 拼装为带 `## 任务` 等标题的文本）。
4. Kimi 流式 `session/update` → `manager.onSessionUpdate` → `applySessionUpdate` 更新任务（文本/思考/工具/计划/用量），并通过 `broadcast` 推送 `delta`/`tool`/`plan`/`task` 等 SSE 事件。
5. 若 Kimi 发 `session/request_permission` → `manager` 挂起审批（任务 `waiting_permission`，记录 `pendingPermissions`，推送只带 `toolCall` 摘要和 `options` 的 `task` 事件给同会话订阅者），此时不回包。模型侧工具视图（`modelFacing`）不返回 `permission`（`permission: null` + `awaitingApproval`），模型看不到审批 id 与 `optionId`。
6. 面板 POST `/permissions/:id/resolve` → 路由校验同源 `Origin` 且 `x-kimi-panel-token` 等于该 SSE 连接签发的面板 token（每连接随机、服务端按 sessionId 绑定、浏览器仅存内存）→ `resolvePermission` 校验 `optionId` 属于该请求的 options → 回包 → 任务恢复 `running`。**信任边界**：token 会发给任何通过 DSH Web 鉴权并为该会话打开 SSE 流的调用方，因此该机制防的是跨站请求、跨会话提交和模型工具“顺手”批准，不是独立的用户身份认证；持有 DSH Web 凭据且能自行打开同会话 SSE 流的程序仍可取得 token。
7. `session/prompt` 返回 `{stopReason}` → 任务 `completed`（或按 stopReason/异常标 `failed`/`cancelled`/`interrupted`）；`settleWaiters` 唤醒 `kimi_wait` / `waitForTask` 的等待者。
8. 工具若带 `wait`，调用 `waitTaskForTool` 等待并返回；超时只返回 `timedOut:true`。

### 一次 `kimi_followup`（同线程追问）

1. 工具要求 `taskId` + `prompt`，只在 `exec.agent.id` 对应的 DSH 会话里解析任务；跨会话直接报错。
2. `manager.followupTask` 找到任务所属线程，在 `thread.tasks` 末尾追加一条 `kind:'followup'` 的任务（不新建线程、不拼装 `## 任务` 外壳、不读取任务外的模型/思考/模式覆盖参数）。
3. 线程正忙（有运行中任务或排队任务）时任务保持 `queued`，立即返回 `busy:true`、`blockedByTaskId` 与 `queuePosition`；空闲时由 `pump()` 在同一 ACP 会话（`thread.acpSessionId`）里执行。
4. 工具带 `wait` 时等待结果；超时只返回 `timedOut:true`，不取消任务。

### 线程配置切换（模型 / 思考 / 权限模式）

- `thread.config` 是用户**期望值**，`thread.configOptions` / `thread.modes` 是 Kimi 通过 ACP 回读的**实际生效值**；面板同时展示两者，并标出“待生效（下一次任务应用）”。
- 线程空闲且 ACP 在线时，`updateThreadConfig` 立即依次应用 `mode → model → thinking`：每个值都通过 `set_config_option` 回读校验，模型值不在 Kimi 提供的选项里时在触碰 ACP 之前拒绝。
- 任意一项失败（包括“接受但回读不一致”）都会按切换前的实际值快照回滚，并把 `{expected, actual, rollback}` 附在错误上返回给面板；`thread.config` 保留上一次成功的期望值。
- 线程忙碌或 ACP 未启动时只保存期望值，不改实际生效值；下一个任务开始前由 `applyResolvedConfig` 统一应用并回读。

### 面板与事件

- `GET /kimi/api/state?sessionId=` 返回该会话的 `{ok, dshSessionId, settings, connection, threads, thread, tasks, pendingPermissions, usage}`。
- 面板挂一条 `EventSource('/kimi/api/events?sessionId=<当前会话>')`；manager 为每条 SSE 连接签发随机 `panel-token`（每连接、绑定 sessionId，只在该流上发送；面板切换会话即清空旧 token 等新连接签发）。带 `dshSessionId` 的事件只投递同会话订阅者，无会话归属的 `usage`/`settings` 广播给所有连接。
- `task` 事件驱动任务卡刷新，`delta` 流式追加文本，`state`/`settings`/`usage` 更新顶栏。会话切换时面板用 `sidRef` 丢弃旧会话的在途响应与事件。
- 任务之外收到的 Kimi 输出（后台回合）记入 `thread.background`，面板单独展示，不混入任何任务的 `resultText`；`session/load`/`resume` 回放期间的历史更新被忽略。
- 主 Agent 提交任务时，`client.js` 的 SSE 监听在当前 `sidebarRight.mounted` 等于该 DSH 会话时自动 `openTab('kimi-collaboration', {params:{sessionId, taskId}})`。

### 重启与恢复

- Host 启动时 `manager.start()` 读入各会话文件，把上次未完成任务标 `interrupted`；等待者不跨重启保留。
- 下一次任务发现普通本地线程有 `acpSessionId` 时尝试 `session/resume`；失败才 `session/new` 并在任务时间线发 `notice`。KAP 导入线程失败必须报错并保留原上下文，绝不回退到 `session/new`。
- 进程空闲回收（`idleMinutes`）只结束子进程，不删线程与任务历史。

## 存储格式

`~/.dsh/dsh-use-kimi/threads/<safe(dshSessionId)>.json`：

```json
{
  "version": 1,
  "dshSessionId": "…",
  "activeThreadId": "thr_…",
  "threads": [
    {
      "id": "thr_…",
      "title": "评审方案",
      "acpSessionId": "…",
      "cwd": "C:/project",
      "config": { "model": "", "thinking": "", "mode": "default" },
      "modes": { "currentModeId": "default", "availableModes": ["default", "plan", "auto", "yolo"] },
      "configOptions": [ … ],
      "status": "idle",
      "createdAt": 0, "updatedAt": 0,
      "tasks": [ { "id": "task_…", "seq": 1, "kind": "handoff", "title": "…", "prompt": "…",
                   "context": "…", "source": "agent", "status": "completed", "attempt": 1,
                   "rootTaskId": "task_…", "revision": 1, "resendOf": null,
                   "attempts": [ { "attempt": 1, "createdAt": 0, "startedAt": 0, "endedAt": 0,
                                   "status": "completed", "resultText": "…", "error": null } ],
                   "resultText": "…", "thinkingText": "…", "tools": [ { "toolCallId": "…", "title": "…",
                     "kind": "execute", "status": "completed", "rawInputText": "…",
                     "rawInputTruncated": false, "contentText": "…", "truncated": false } ], "plan": [],
                   "error": null, "stopReason": "end_turn", "usage": { "used": 0, "size": 0 } } ]
    }
  ]
}
```

实际字段以 `lib/threads.js` 为准；文件采用临时文件 + rename 原子替换，避免半写。

- 重发（`resendTask`）生成新任务（`resendOf` 指向被重发的任务），并继承同一 `rootTaskId`，`revision` 从 1 递增；重试（`retryTask`）复用同一任务对象，`attempt` 递增并把每次执行写入 `attempts[]`。
- 工具轨迹按 `toolCallId` 合并乱序到达的 `tool_call` / `tool_call_update`，后续的状态更新不会清空先前已捕获的输入/输出；`rawInputText` 上限 16000 字符、`contentText` 上限 8000 字符、`content` JSON 上限 32000 字符，单任务全部工具文本预算 160000 字符（超出时从最旧的工具开始省略详情并标记）。超限的 `rawInput` 对象不再落盘，只保留截断文本。

## 生命周期

- `index.js apply(ctx)`：
  - 创建 `KimiManager`（读设置）。
  - `ctx.effect(() => { manager.start(); return () => manager.stop() })`。
  - `ctx.effect(() => registerRoutes(ctx, manager))`。
  - `ctx.effect(() => registerTools(ctx, manager))`。
- `manager.stop()`：取消空闲定时器，对活动任务先发 `session/cancel`（尽力而为），对每个已建立的 ACP 会话发 `session/close`（同样尽力而为），随后结束每个子进程树，关闭用量轮询，最后通知所有等待者失败/取消。
- 插件停用/卸载后不应残留 `kimi acp` 子进程；管理器对 `ctx.on('dispose')` 等生命周期由 `ctx.effect` 返回的 disposer 触发。

## 设计取舍

- **不依赖 `@deepseek-ai/*`**：`index.js` 不 import DSH 运行时包；客户端通过 `window.__ModuleLoader__` 注入 `react`/服务。避免安装时模块解析失败与版本漂移。
- **自实现 ACP 客户端**：保持零第三方依赖；协议面（请求/通知/反向请求）可控，且 DSH `subagent-acp` 的依赖在 profile 顶层不可用。
- **线程按 DSH 会话分文件**：删除/归档 DSH 会话后其线程文件仍在磁盘，可人工清理；不同 DSH 会话的线程互不可见。
- **审批只走 HTTP 同源路由**：与工具解耦；`Origin` 校验 + JSON POST + 每连接签发、按会话绑定、仅面板内存持有的 `x-kimi-panel-token`（信任边界见上文，不等同于独立用户认证）；工具输出的 `modelFacing` 视图剥离审批 id/options；`mode` 只能由面板/用户设置，模型工具与 `source:'agent'` 任务传 `mode` 被拒绝。
- **权限模式默认人工审批**：`session/new` / `resume` 后显式 `set_mode('default')` 并回读校验，不一致则 fail closed。
- **零残留**：`AcpClient.start()` 失败时自行 `stop()` 结束子进程；Windows 用 `taskkill /T /F` 清理进程树。
- **KAP 只读额度**：不维护 KAP 连接状态与 WS，不自动拉起 `kimi web`，降低失败模式与复杂度。
