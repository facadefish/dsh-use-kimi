# 架构说明

面向想改代码的人。读完后你应该知道：哪段代码负责什么、数据从 Kimi 到面板经过哪几层、加一个功能要动哪些文件。

## 两半：Host 与 Client

DSH 插件由两个独立进程边界组成：

| 半 | 文件 | 运行位置 | 能做什么 | 不能做什么 |
| --- | --- | --- | --- | --- |
| Host | `index.js` + `lib/*` | DSH 服务端（Node） | 读 token、连 KAP、注册 HTTP 路由与工具、维护状态 | 不能渲染 React |
| Client | `client.js` | 浏览器（DSH Web） | 渲染侧栏与主面板、调用同源 `/kimi/api/*`、消费 SSE | 不能读文件、不能拿 token |

`index.js` 在 `apply(ctx)` 里创建一个 `Hub` 实例，然后用三个 `ctx.effect` 注册：Hub 生命周期、路由、工具。所有注册都返回清理函数，插件禁用/卸载时 socket、定时器、SSE 连接、路由、工具全部释放。

```js
export const name = 'dsh-use-kimi'
export const inject = ['webServer', 'tools']
```

`inject` 只声明真正必需的服务：`webServer`（挂路由）和 `tools`（注册工具）。工作目录、locale 等都是可选读取。

## 数据流

```
Kimi Code (kimi web, 127.0.0.1:<随机端口>)
   │  REST /api/v1/*            WS /api/v1/ws（Authorization: Bearer <token>）
   ▼                             ▼
lib/kap.js (发现/拉起/REST)   lib/ws.js (最小 RFC6455 客户端)
   └────────────┬────────────────┘
                ▼
            lib/hub.js
   连接状态 · 会话缓存 · 单会话订阅 · 事件归并
                │
        ┌───────┴────────┐
        ▼                ▼
 lib/routes.js      lib/tools.js
 /kimi/api/*        六个 kimi_* 工具
        │
        ▼ SSE（event: state / sessions / usage / frame / watch / notice）
   浏览器 client.js
   时间线归约 reduceFrame · 组件渲染
```

关键点：

- **token 不跨进程边界**。浏览器只拿到已经脱敏的 `state` 快照与 KAP 原始帧（帧里没有 token）。
- **WS 按会话订阅**：`Hub` 同时只 `subscribe` 一个会话（`watchSid`）。切换会话时先 `unsubscribe` 旧会话再订阅新会话；`item`/`turn` 帧不带会话 id，所以只能用单订阅避免歧义。
- **SSE 是广播**：`Hub.emit()` 把事件写给所有连接的 `res`；每个浏览器页面一个 SSE 连接。
- **时间线归约在前端**：Host 不解析 item 语义，只转发；`reduceFrame()` 把 `turns` / `turn` / `item` / `item_delta` / `item_updated` / `interaction` / `notice` 折叠成 `{turns:[{ordinal,status,items:[]}]}`。

## Host 模块

### `lib/kap.js`

| 导出 | 职责 |
| --- | --- |
| `readToken()` | 读 `~/.kimi-code/server.token` |
| `readInstances()` | 读 `~/.kimi-code/server/instances/*.json`，按 `product`/`started_at` 排序 |
| `probeKap(origin, token)` | `GET /api/v1/kap.md`，200 才算活 |
| `probeHealth(origin)` | `GET /api/v1/healthz`（免 token），用于廉价存活检查 |
| `discover()` | 遍历实例，返回第一个活的 `{origin, token, meta}` |
| `spawnServer(binPath)` | `kimi web --host 127.0.0.1 --port 0 --no-open --log-level error`，detached |
| `discoverOrStart(opts)` | 轮询发现；必要时拉起并等 25 秒 |
| `class KapApi` | `request(path, {method, body})` 解 `{code,msg,data}` 信封；`code !== 0` 抛 `KapError` |

`KapError` 带 `code` 与 `status`；`40902 / 41001 / 41002 / 40404` 会被上层标记为「卡片失效」。

### `lib/ws.js`

Node 的 `WebSocket` 不能带自定义请求头，而 KAP 的 `/api/v1/ws` 要求 `Authorization`。所以这里手写了最小 RFC6455：

- 握手：`http.request` + `Connection: Upgrade` / `Upgrade: websocket` / `Sec-WebSocket-Key`；
- 发送：客户端帧必须加 4 字节掩码；
- 接收：处理 126/127 扩展长度、分片、`ping(0x9)`→`pong(0xA)`、`close(0x8)`；
- 暴露 `WsClient`：`connect()` / `send(obj)` / `close()`，未 open 时自动排队。

### `lib/hub.js`

插件的状态机。字段：

```
status: idle | connecting | online | offline | error
conn: {origin, version, product, serverId, pid} | null
api: KapApi | null
sessions: Session[]        sessionsTotal / sessionsHasMore / sessionsToken
usage / user / models      缓存的 REST 数据
watchSid / follow          当前订阅的会话、是否跟随最新
ws / wsOpen / lastFrameAt  WS 连接与最后收帧时间
sse: Map<id, res>          所有 SSE 客户端
```

定时器：`pollTimer`（会话列表，默认 5s）、`usageTimer`（额度，60s）、`healthTimer`（5s）、`heartbeatTimer`（15s）、`reconnectTimer`（指数退避，上限 30s）。

对外方法（路由与工具都用它们）：

- `start()` / `stop()`：生命周期。
- `connect({force})`：发现 + 连 WS + 刷新会话/额度/模型/用户。
- `snapshot()`：`/kimi/api/state` 的内容（全部脱敏）。
- `setWatch(sid, {follow})`：切换订阅。
- `timeline(sid, {before, limit})`：读单会话的时间线、待审批项。
- `createSession()` / `sendPrompt()` / `steer()` / `cancel()` / `answerInteraction()`。
- `waitIdle(sid, {timeoutMs})`：轮询 `:wait`，供 `kimi_send` / `kimi_handoff` 使用。
- `usageWindows()` / `pressure()` / `suggestions()`：额度与压力档位。
- `loadMoreSessions()` / `searchSessions(q)`：列表分页与搜索（KAP 全局搜索关闭时本地过滤）。

### `lib/routes.js`

`registerRoutes(ctx, hub)` 用 `ctx.webServer.register({kind:'prefix', path:'/kimi/api', handler})` 注册一个前缀路由。所有响应都是 JSON（SSE 除外）。路由清单：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/kimi/api/state` | 全量状态快照 |
| GET | `/kimi/api/events` | SSE 事件流 |
| POST | `/kimi/api/connect` | 强制重连 |
| POST | `/kimi/api/refresh` | 刷新会话/额度/用户 |
| POST | `/kimi/api/watch` | 切换订阅（`sessionId` 或 `auto`） |
| GET | `/kimi/api/sessions` | 会话列表（`?q=` 搜索） |
| POST | `/kimi/api/sessions` | 新建会话 |
| POST | `/kimi/api/sessions/more` | 加载下一页会话 |
| GET | `/kimi/api/sessions/:sid/timeline` | 时间线（`?before=` 翻页） |
| POST | `/kimi/api/sessions/:sid/prompt` | 发送 |
| POST | `/kimi/api/sessions/:sid/steer` | 纠偏 |
| POST | `/kimi/api/sessions/:sid/cancel` | 停止 |
| POST | `/kimi/api/sessions/:sid/approval` | 回答审批 |
| GET/POST | `/kimi/api/settings` | 读/写设置 |

安全：`sameOrigin()` 校验 `Origin` 与 `Host` 一致（无 `Origin` 的 curl 放行），否则 403；`readBody()` 限制 1MB。

### `lib/tools.js`

六个工具都用普通对象注册（不依赖 `@deepseek-ai/dsh-tools`）：

```js
ctx.tools.register({
  name: 'kimi_usage',
  description: '...',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true }, render: (args, value) => [{ type: 'text', text: renderUsage(value) }] },
  async execute() { return hub.usageReport() },
})
```

## Client 模块（`client.js`）

单文件，`window.__ModuleLoader__.load({ id, factory(require) })`。结构：

1. **词典**：`ZH` / `EN` 两个对象，约 130 个键。
2. **CSS**：一个 `<style>` 字符串，全部类名 `kb-*`，只用 `--dsw-alias-*` 变量。
3. **`useBridge()`**：状态与动作的单一来源。
   - `EventSource('/kimi/api/events')`，监听 `state` / `sessions` / `usage` / `watch` / `frame` / `notice`；
   - 断线 2.5 秒轮询 `/state` + `/timeline` 兜底；
   - `loadTimeline(sid, {before, quiet})` 带 `loadSeq` 代次，防旧响应覆盖；
   - `actions`：`watch` / `send` / `steer` / `stop` / `answer` / `create` / `saveSettings` / `loadMoreSessions` / `searchSessions` / `reconnectLive`。
4. **`reduceFrame()`**：纯函数，输入当前 `timeline` 与一帧，返回新时间线。
5. **组件**：`KimiPanel`（壳）、`TopBar`、`UsageCard`、`SessionList`、`Timeline`、`TurnView`、`ItemView`、`ToolCard`、`ApprovalCard`、`Composer`、`SettingsSheet`、`CreateSheet`、`EmptyState` 等。
6. **注册**：`ctx.locale.register(NS, 'zh'/'en', …)`、`ctx.slots.inject('sidebar.panellist', …)`、`ctx.slots.inject('main', …)`。

### 高度与布局：为什么面板要自己量高度

宿主把面板放进 `main` 槽时，外层容器的高度**不总是确定值**：窗口刚刚变过尺寸、抽屉与全局面板切换的中间态、极矮窗口，都会让某一层变成 `auto`。这时面板身上的 `height:100%` 会退化成「按内容算高」——内容少就塌成一条 48px 顶栏，内容多就把整页撑出滚动条。

`useFillHeight()` 就是兜底：

1. 用 ref 回调加 `useState` 记住根节点，节点被替换（首屏加载态 → 正常态）后会重新跑一遍；
2. 挂载时**同步**量一次（不等下一帧），并监听 `ResizeObserver`、`window.resize`、`visualViewport.resize`、`visibilitychange`；
3. 量法：`room = 视口高度 - 面板顶边`。宿主给的高度 ≥240 且不超过 `room`，就用宿主的；否则用 `room` 兜底；
4. 结果写成内联像素高度，`height:100%` 只作为脚本未生效时的退路。

Kimi 自带 webui 用的是更彻底的做法：外壳 `position:fixed` 加 `100dvh`，每层 `min-height:0` 加 `overflow` 裁剪。我们改不了宿主外壳，所以退一步只保证自己的根节点高度确定。

### 加一个面板视图

1. 在 `client.js` 里加组件；
2. 在 `KimiPanel` 的右栏分支里加条件；
3. 如需新数据，先在 Host 的 `hub.snapshot()` 或新路由里提供（**不要在浏览器直接访问 KAP**）。

### 加一个工具

1. 在 `lib/tools.js` 的 `registerTools()` 里加一个 `ctx.tools.register({...})`；
2. `parameters` 写完整 JSON Schema；`execute` 返回满足 `output.schema` 的对象；
3. 在 `docs/DETAIL.md` 的工具表里补一行，并在 `CHANGELOG.md` 记一笔。

## 调试

- 看状态：`curl http://127.0.0.1:3080/kimi/api/state`（含 status / wsOpen / watch / usage）。
- 看事件：`curl -N http://127.0.0.1:3080/kimi/api/events`。
- 重载 Host：DSH 插件管理器里禁用再启用该插件。
- 客户端改动：DSH 自带 client HMR，保存 `client.js` 会刷新页面；面板可能被收起，重新点侧栏即可。
- KAP 原始协议：`~/.kimi-code` 下的实例；插件在 `.scratch/` 里留有 `kap.md` / `openapi.json` / `asyncapi.json`（不随仓库发布）。

## 不变量（改代码时别破坏）

1. **token 不出 Host 进程**：任何新增路由/字段/日志都要检查。
2. **跨源必须 403**：新路由走同一个 `route()` 入口，不要绕过 `sameOrigin()`。
3. **所有注册都要能被清理**：`ctx.effect` 返回 disposer。
4. **单一订阅**：不要在别处再开第二个 WS 或再订阅第二个会话。
5. **审批结果以服务端回执为准**：前端不得先改状态再请求。
