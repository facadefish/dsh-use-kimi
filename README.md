<div align="center">

<img src="icon.svg" alt="dsh-use-kimi — DeepSeek Harness 的 Kimi Code 插件图标" width="112">

# dsh-use-kimi · Kimi 协同台

**把本机的 Kimi Code 作为副服务和评审模型接进 DeepSeek Harness：右侧协同清单 + 六个 agent 工具。**

[简体中文](README.md) | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-6f42c1?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![dsh topic](https://img.shields.io/badge/topic-dsh%20%7C%20plugin-0b7285?style=flat-square)](https://github.com/topics/dsh-plugin)
[![dependencies: none](https://img.shields.io/badge/dependencies-none-4b6fff?style=flat-square)](#开发与测试)
[![build: none](https://img.shields.io/badge/build-none-7da1de?style=flat-square)](#开发与测试)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![GitHub stars](https://img.shields.io/github/stars/facadefish/dsh-use-kimi?style=flat-square&label=%E2%98%85&color=08c)](https://github.com/facadefish/dsh-use-kimi/stargazers)

</div>

> **一句话**：DSH 负责想和调度，Kimi 负责评审方案、验收成果。这个插件用 **ACP** 把任务交给 Kimi，在右侧「Kimi 协同」面板看到交了什么、Kimi 做了什么、返回了什么，并在这里回答审批、继续追问、查看额度。
>
> v0.4.0 起主通道是 ACP（`kimi acp` 子进程），不再需要常驻 `kimi web`；KAP 仅作为可选的只读额度来源与可选的跨端会话续接。

---

## 目录

| 开始使用 | 能力与原理 | 参考 |
| :--- | :--- | :--- |
| [为什么需要它](#why)<br>[功能一览](#features)<br>[快速开始](#quickstart)<br>[六个工具](#tools) | [工作原理](#how)<br>[安全边界](#security)<br>[配置](#config) | [常见问题](#faq)<br>[已知限制](#limits)<br>[文档](#docs)<br>[路线图](#roadmap) |

<a id="why"></a>

## 为什么需要它

DSH 主 Agent 在关键节点需要一个”副评审”：把方案或成果交给 Kimi 复核，拿回意见后再继续。直接在终端里跑 Kimi 会丢失上下文——交了什么、Kimi 看了什么、在哪一步需要批准，都散落在外面。

这个插件把这条链路收进 DSH：

- **派得出去**：主 Agent 用 `kimi_handoff` 把方案/成果交给 Kimi；不接管 DSH 主模型。
- **看得清楚**：右侧「Kimi 协同」面板按任务列出”交出的内容 → Kimi 进度 → 返回结果”，可展开、复制、编辑重发。
- **管得住审批**：Kimi 按自己的权限规则请求审批时，审批卡只出现在侧栏，由你点允许/拒绝；主 Agent 没有任何审批工具。
- **算得清额度**：用量条显示 5 小时/7 天已用比例、重置时间与压力档；离线时明确显示不可用，不伪造数据。
- **不翻全部会话**：只保留本插件自己的协同线程，不提供模型工具或通用会话浏览器去列出、读取其它 Kimi Code 会话；显式开启 `kapContinuationEnabled` 后仅在本机 `kimi web` 会话选择器里只读列出并手动选择导入。

<a id="features"></a>

## 功能一览

| 能力 | 说明 |
| :--- | :--- |
| ACP 子进程 | 每个线程按需启动一个 `kimi acp`，JSON-RPC over stdio；空闲回收，插件停用/取消时结束进程树 |
| 线程与协同清单 | 每个 DSH 会话下可有多个协同线程（新建/重命名/删除）；任务记录交出的 prompt、思考、工具轨迹（可展开查看输入/输出，超大内容按预算截断标记）、结果与状态；重发会记录版本号，重试会记录第几次执行 |
| 右侧面板 | 顶栏：连接点、用量条、评审者行（独立标签，当前仅 Kimi Code）、线程切换、模型/思考/模式 select（区分“实际生效”与“待生效”）、设置；中部：任务卡时间线；底部：直接给 Kimi 发消息/追问 |
| 审批卡 | 按 ACP `session/request_permission` 的 `toolCall` 字段展示命令、文件变更、路径；按钮按 `options[].kind` 生成并回传原始 `optionId` |
| 安全默认 | 新会话先用 `session/set_mode` 设为 `default`（手动审批）并回读校验；`auto`/`yolo` 只能由用户明确切换 |
| 用量条 | 只读访问本机运行中的 `kimi web` 的 OAuth 接口；未运行/未登录显示不可用，不自动拉起进程 |
| 诊断与自检 | 面板设置区一键运行 7 项只读检查（Kimi 版本、ACP 初始化、登录/额度、设置文件、DSH profile），只展示本地报告，不写文件、不记录 token/密钥，报告不含会话正文或用户输入 |
| KAP 续接（可选） | 设置里显式开启后，可只读列出本机 `kimi web` 的 Kimi 会话，并选择一个导入为新的协同线程；必须 `session/load` 成功回放，失败即回滚，绝不新建替代会话；默认关闭 |
| 自动展开 | 主 Agent 提交任务时，如果当前正看着该 DSH 会话，右侧面板自动打开并定位到最新任务 |

<a id="quickstart"></a>

## 快速开始

### 环境

1. **Kimi Code**（含 `kimi acp`，且已登录：`kimi login`）。
2. **DeepSeek Harness ≥ 0.4.0-rc.2**（`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`），能打开 Web 界面（默认 `http://127.0.0.1:3080`）。
3. Node.js ≥ 20（DSH 自带运行环境即可）。

### 安装

> 本包未发布到 npm。以下方式任选其一：

**方式 A：从 GitHub Release 安装（推荐，发布后）**

```bash
dsh plugin --profile web add https://github.com/facadefish/dsh-use-kimi/releases/download/v0.5.0/dsh-use-kimi-0.5.0.tgz
```

**方式 B：从源码目录安装（开发/本机调试）**

```bash
git clone https://github.com/facadefish/dsh-use-kimi.git
cd dsh-use-kimi
dsh plugin --profile web add .
```

**方式 C：用自带安装器（少记 CLI 语法）**

```bash
node bin/install.mjs --profile web          # 链接当前目录
node bin/install.mjs --profile web --pack   # 先 npm pack 再装 tarball
node bin/install.mjs --profile web --dry-run --dsh "pnpm dsh"
```

**方式 D：在 DSH 界面安装**

「插件 → 发现 → 安装」，或「插件 → 本地目录 / 压缩包」。

安装后刷新 DSH Web 页面。右侧栏顶部会出现「Kimi 协同」标签；也可以通过右侧栏「开始」页的「Kimi 协同」卡片打开。打开后底部有设置区（`kimiBin`、默认模型、思考深度、默认模式、默认 cwd、空闲回收分钟数、用量轮询秒数）。

### 首次使用

1. 在右侧栏顶部标签或「开始」页卡片打开 **Kimi 协同**（或直接在对话里对 DSH 说：”把这份方案交给 Kimi 评审”，主 Agent 会调 `kimi_handoff`）。
2. 面板顶部确认连接点为绿色（ACP 可用）；用量条若显示”不可用”，说明本机没有运行中的 `kimi web`，不影响评审功能。
3. 任务卡出现后，可展开查看”交给 Kimi 的内容”、实时进度与最终结果；需要审批时卡片上出现允许/拒绝按钮。
4. 在底部输入框直接追加要求；点任务卡上的”重新发送”会以新的一次尝试重新提交（不修改历史）。

<a id="tools"></a>

## 六个工具

工具全部绑定到调用方 DSH 会话（`exec.agent.id`），只能看到本会话自己的协同线程。

| 工具 | 作用 | 关键参数 |
| :--- | :--- | :--- |
| `kimi_handoff` | 把评审/验收任务交给 Kimi，写入当前协同线程（只创建新交办任务） | `prompt`（必填）、`title`、`context`、`model`、`thinking`、`wait`（秒，默认 0，上限 900） |
| `kimi_followup` | 在已有任务所在的同一线程/同一 ACP 会话继续追问，不新建线程、不能覆盖模型/思考/模式；线程忙时排队并返回 `busy`/`queuePosition` | `taskId`（必填）、`prompt`（必填）、`title`、`wait`（秒，默认 0，上限 900） |
| `kimi_status` | 非阻塞查任务状态；不传 `taskId` 时列当前线程最近任务 | `taskId`、`limit`（默认 5，上限 50） |
| `kimi_wait` | 阻塞等待任务结束并取回结果；**超时如实返回”仍在等待”，不当作失败** | `taskId`、`timeoutSeconds`（秒，默认 300，上限 900） |
| `kimi_cancel` | 只取消任务当前回合（`session/cancel`），不杀进程、不删线程 | `taskId` |
| `kimi_usage` | 只读查看 Kimi 额度/用量/重置时间/压力档与建议 | 无 |

**故意不提供的工具**：

- 任何审批应答工具（`kimi_approve` 等）——审批只能从右侧面板提交：同源 `Origin` + 该 SSE 连接随机签发、绑定到 `sessionId` 的 `x-kimi-panel-token`，且模型侧工具输出看不到审批 id/选项。**信任边界说明**：该 token 发给任何已通过 DSH Web 鉴权并打开同会话 `/kimi/api/events` 的调用方；它阻止跨站请求、跨会话提交和模型工具直接批准，但不是独立的用户身份认证——持有 DSH Web 凭据且能自行打开同会话 SSE 流的程序仍可取得 token；
- `kimi_sessions`、`kimi_delete` 等全部 Kimi 会话管理。

<a id="how"></a>

## 工作原理

```
DSH 主 Agent ──kimi_handoff/kimi_wait──▶ Host 插件（manager + ACP client）
                                          │  JSON-RPC over stdio（kimi acp）
                                          ▼
                                    Kimi Code（模型/工具/权限规则）
                                          │  session/update 流
浏览器「Kimi 协同」面板 ◀── SSE /kimi/api/events ── Host（线程/任务/审批/用量）
        │  POST /kimi/api/tasks、/permissions/:id/resolve
        └──────────────────────────────────────────────▶ Host
```

- **ACP 客户端**（`lib/acp.js`）：启动 `kimi acp`，`initialize` → `session/new`（或 `session/resume`），按线程串行发送 `session/prompt`；把 `session/update` 归纳成任务进度；处理 Kimi 反向请求（读/写文件、终端、权限审批）。
- **线程与任务**（`lib/threads.js` + `lib/manager.js`）：每个 DSH 会话持久化到 `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json`，记录线程、ACP sessionId、cwd、配置与任务清单（含每次尝试记录）。重启后尝试 `session/resume`，失败会给出可见提示并允许新建线程。
- **权限模式**：`session/new` 后立即 `session/set_mode` → `default` 并回读确认；之后每次新建/恢复都会校验模式，读回不一致直接失败，不会在未知模式下发 prompt。
- **额度**（`lib/usage.js`）：读取本机 `~/.kimi-code/server.token` 与运行中的 `kimi web` 实例地址，带 token 请求只读 OAuth 接口；不写 token 到磁盘/SSE/工具输出。
- **路由**（`lib/routes.js`）：同源 `/kimi/api/*`（`state`、`settings`、`usage`、`events`、`threads/...`、`tasks/...`、`permissions/:id/resolve`），带 Origin 校验，不对外网开放；SSE 事件只投递订阅该 `sessionId` 的连接；写操作无 `Origin` 直接 403，审批另需该连接签发的 `x-kimi-panel-token`。

<a id="security"></a>

## 安全边界

- **模型不能代批**：工具清单里没有审批工具；审批应答只走面板同源路由。`approval policy=never` 的 DSH 会话里，Kimi 请求审批仍然由侧栏决定。
- **默认手动模式**：`default` 模式按 Kimi 自身权限规则请求审批；`auto`/`yolo` 可能自动放行更多操作，面板有风险提示，只有用户明确选择才会生效。
- **本地优先**：线程、任务、设置都在本机 `~/.dsh/dsh-use-kimi/`；插件不新增遥测、不含云同步。**注意**：prompt、附加上下文、文件内容和工具结果会按 Kimi 模型服务请求发送给 Kimi，这是服务本身的行为。
- **插件自身不存储 token**：额度查询只在 Host 内存中带 `server.token` 访问 loopback 的 `kimi web`，token 不出现在前端、SSE、任务存储或工具输出里。
- **不自动拉起 `kimi web`**：额度不可用时就显示不可用；评审走 ACP，不依赖 KAP。
- **KAP 只读导入（可选）**：默认关闭；开启后只列出本机 `kimi web` 的会话供你选择一个导入，不向 KAP 发 prompt、不改写 Kimi 会话文件；导入必须 `session/load` 成功回放，失败即回滚。
- **不改写 Kimi 会话文件**：只读用量接口；线程映射保存在插件自己的目录。

<a id="config"></a>

## 配置

设置存在 `~/.dsh/dsh-use-kimi/settings.json`（可用环境变量 `DSH_USE_KIMI_HOME` 改根目录），在右侧面板的设置区修改，也可手动编辑：

| 键 | 默认 | 说明 |
| :--- | :--- | :--- |
| `kimiBin` | `""` | 覆盖 `kimi` 可执行文件路径；空表示自动（`KIMI_CODE_HOME/bin` 或 PATH） |
| `defaultModel` | `""` | 新线程默认模型；空表示沿用 Kimi `config.toml` 默认值 |
| `defaultThinking` | `""` | 新线程默认思考深度：`low` / `high` / `max`，空表示沿用默认 |
| `defaultMode` | `default` | 新线程默认权限模式：`default` / `plan` / `auto` / `yolo` |
| `defaultCwd` | `""` | DSH 会话没有 cwd 时的兜底工作目录 |
| `idleMinutes` | `15` | 空闲多少分钟后回收 ACP 子进程（0 = 不回收） |
| `usagePollSeconds` | `120` | 用量轮询间隔秒数（0 = 仅手动刷新） |
| `kapContinuationEnabled` | `false` | 是否允许只读列出/导入本机 `kimi web` 的 KAP 会话；默认关闭 |

环境变量 `KIMI_CODE_HOME` 用于指定 Kimi 账号目录（ACP 子进程与额度查找会使用同一目录）。

<a id="faq"></a>

## 常见问题

- **为什么不用 `kimi web`（KAP）做主通道？** ACP 是编辑器/agent 与 Kimi 对话的标准协议，支持流式更新、权限审批、会话恢复与模型/模式切换，且按需拉起子进程即可；KAP 适合跨端续聊和只读额度，作为可选能力更合适。
- **为什么看不到其它 Kimi Code 会话？** 默认设计如此：这个插件只管理本插件自己的协同线程，避免泄露/误操作其它会话。v0.5.0 起可在设置里显式开启 `kapContinuationEnabled`，只读列出本机 `kimi web` 的会话并手动选择导入；不开启就不会读取或展示任何其它会话。
- **额度显示“不可用”怎么办？** 启动一个 `kimi web` 并登录即可；插件不会自动拉起它。
- **`kimi acp` 启动失败或报 `auth_error`？** 先在终端执行 `kimi login` 并运行 `kimi -p "返回 OK"` 验证账号；若报账号并发/风控限制，按提示联系 Kimi 服务方，插件本身不绕过。
- **支持多个 Kimi 线程并行吗？** 同一线程内任务串行执行；同一 DSH 会话内不同线程各自维护独立 ACP 会话，可同时运行，SSE 按 DSH 会话隔离。实现范围不含跨 DSH 会话的并行监控或独立守护进程；并行是否受账号并发限制取决于 Kimi 侧。
- **为什么任务停在等待授权？** Kimi 在 `default` 模式请求了权限，请到右侧任务的审批卡选择允许/拒绝；也可以停止任务。

<a id="limits"></a>

## 已知限制

- 单个线程同一时刻只运行一个任务（排队）；取消只停当前回合。
- 普通本地线程恢复到原 ACP 会话失败时，会回退为新建 Kimi 会话并在时间线提示（不丢历史）；KAP 导入线程恢复失败会报错并保留原上下文，不会新建替代会话。
- 用量数据依赖本机运行中的 `kimi web`；无网络/未登录时显示不可用。
- `default` 模式并非"所有操作必审"：Kimi 对部分安全命令（如 `echo`）可能直接执行，这是 Kimi 自身权限规则，插件不篡改。
- `edit`/`reject` 后续反馈在回合结束后作为 followup 消息发送，不是同一请求里的附加字段。
- 不提供旧版 DSH（< 0.4.0-rc.2）的右侧栏降级。
- 旧版 v0.2.x 的 KAP 会话浏览、自动拉起 `kimi web`、`kimi_approve`/`kimi_reply`/`kimi_sessions` 工具已移除；v0.5.0 的 KAP 导入是默认关闭的显式只读导入，见 [CHANGELOG](CHANGELOG.md)。

<a id="docs"></a>

## 文档

| 文档 | 适合谁 | 内容 |
| :--- | :--- | :--- |
| [用户使用说明书（图文）](docs/GUIDE.html) | 第一次使用 | 生活类比、分步操作、判断题自测 |
| [详细说明](docs/DETAIL.md) | 使用者与维护者 | 协议细节、权限、数据、隐私与 FAQ |
| [架构说明](docs/ARCHITECTURE.md) | 维护者 | 模块职责、数据流、存储格式、生命周期 |
| [DSH 兼容性](docs/COMPATIBILITY.md) | 维护者 | DSH 0.4.0-rc.2 接口审计与验证记录 |
| [更新记录](CHANGELOG.md) | 所有人 | 版本变更 |

<a id="roadmap"></a>

## 路线图

- **v0.4.0**：ACP 主线、右侧协同面板、五工具、审批卡、显式安全模式、只读用量。
- **v0.4.1**：新增 `kimi_followup` 同线程追问工具（`kimi_handoff` 不再暴露 `kind`）；重发版本/执行次数记录；模型/思考/模式切换改为事务式回读并支持部分失败回滚，界面区分实际生效与待生效；工具轨迹支持乱序合并、展开详情、截断标记与预算控制。
- **v0.5.0（当前）**：诊断与自检（7 项只读检查 + 面板报告，不泄露 token/密钥/会话正文）；可选 KAP 跨端会话续接（默认关闭，显式导入，`session/load` 失败回滚且不新建替代会话）；自带安装器；同一 DSH 会话内多线程并行可行性已验证（独立线程/ACP 会话各自运行，SSE 按会话隔离；不含跨 DSH 会话并行监控或独立进程）。
- **不做**：在 DSH 主 Agent 中接入 Kimi 主模型；浏览全部 Kimi Code 会话；多账号体系。

<a id="development"></a>

## 开发与测试

```bash
npm test    # 零依赖 node:test：fake kimi ACP 服务端 + manifest + 插件冒烟
```

- 测试用假的 `kimi acp` 脚本（`tests/fake-kimi.mjs`，经 `tests/fake-kimi.cmd` 在 Windows 上运行）驱动真实的 `lib/manager.js` 与 `lib/acp.js`，不消耗 Kimi 额度。
- 结构：`index.js` Cordis 入口；`lib/acp.js` ACP 客户端；`lib/manager.js` 线程/任务/审批/调度；`lib/threads.js` 持久化；`lib/usage.js` 只读用量；`lib/routes.js` 同源路由；`lib/tools.js` 六个模型工具；`client.js` 右侧面板（无构建步骤）。
- 本仓库**不依赖任何 `@deepseek-ai/*` 包**，安装时不会触发模块解析失败；`client.js` 通过 DSH 客户端模块加载器注册。

## 许可证

[MIT](LICENSE)
