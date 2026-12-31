<div align="center">

<img src="icon.svg" alt="dsh-use-kimi — DeepSeek Harness 的 Kimi Code 插件图标" width="112">

# dsh-use-kimi · Kimi 协同台

**把本机的 Kimi Code 接进 DeepSeek Harness：侧栏实时面板 + 六个 agent 工具。**

[简体中文](README.md) | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-6f42c1?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![dsh topic](https://img.shields.io/badge/topic-dsh%20%7C%20plugin-0b7285?style=flat-square)](https://github.com/topics/dsh-plugin)
[![dependencies: none](https://img.shields.io/badge/dependencies-none-4b6fff?style=flat-square)](#development)
[![build: none](https://img.shields.io/badge/build-none-7da1de?style=flat-square)](#development)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![GitHub stars](https://img.shields.io/github/stars/facadefish/dsh-use-kimi?style=flat-square&label=%E2%98%85&color=08c)](https://github.com/facadefish/dsh-use-kimi/stargazers)

<img src="docs/images/panel.png" alt="Kimi 协同台侧栏面板：额度卡、会话列表、实时时间线与审批卡" width="100%">

<sub>v0.2 实机截图；账号昵称与额度数字已打码。</sub>

</div>

> **一句话**：DSH 负责想和调度，Kimi 负责跑长任务。这个插件让两边共享一个侧栏面板——看得到进度，管得住审批，派得了活。
>
> `dsh-use-kimi` is a DeepSeek Harness (DSH) plugin that bridges your local **Kimi Code** service into a live sidebar panel with approvals, usage, and six agent tools. The KAP token never leaves the DSH host process.

---

## 目录

| 开始使用 | 能力与原理 | 参考 |
| :--- | :--- | :--- |
| [为什么需要它](#why)<br>[功能一览](#features)<br>[快速开始](#quickstart)<br>[六个工具](#tools) | [工作原理](#how)<br>[安全边界](#security)<br>[配置](#config) | [常见问题](#faq)<br>[已知限制](#limits)<br>[文档](#docs)<br>[路线图](#roadmap) |

<a id="why"></a>

## 为什么需要它

DSH 和 Kimi Code 原本是两条互相看不见的流水线：一边是你在用的 AI 开发环境，一边是终端里的 Kimi。

结果是三件麻烦事：

- **切窗口**：Kimi 跑到哪一步、有没有卡住，只能回到终端看。
- **审批断链**：Kimi 要写文件或执行命令时会停下等人，但人在 DSH 里，根本不知道它在等。
- **派活靠复制**：想把 DSH 的任务交给 Kimi，只能手动复制提示词、粘贴、再回来对结果。

`dsh-use-kimi` 把这三件事收进一个面板：

| 原来的做法 | 装上之后 |
| --- | --- |
| 终端、DSH 来回切 | 侧栏一个面板看完全部回合 |
| 审批请求在终端里等 | 面板弹审批卡，倒计时与工具目标一目了然 |
| 复制粘贴提示词 | `kimi_handoff` 一句话派活，结果自动回传 |
| 不知道额度还剩多少 | 5 小时 / 7 天额度、重置时间、压力档位常驻 |

<a id="features"></a>

## 功能一览

- **连接健康**：自动发现本机 KAP 服务（读取 token 与实例文件），必要时自动拉起 `kimi web`；断连后几秒内变「未连接」，恢复后自动重连并补拉时间线。
- **会话列表**：最近会话、活动状态、上回合结果、待审批标记；支持标题/目录搜索与「加载更多」分页。
- **实时时间线**：KAP WebSocket 事件经同源 SSE 转发到面板；思考、工具调用、正文逐字流式刷新，滚动跟随且不抢你向上阅读。
- **审批卡**：`manual`（人工审批）会话的写文件/执行命令会挂起；卡片展示工具名、目标路径/命令、过期秒级倒计时。批准 / 拒绝 / 取消**都以服务端回执为准**，失败时原地报错并提供刷新入口——不会出现「假成功」。
- **额度与模型**：5 小时 / 7 天额度、重置时间、压力档位（充足 / 正常 / 偏紧 / 告急）、模型分派建议；数据来自 `/oauth/usage`，可与 `kap.mjs usage --json` 对账。
- **发送 / 纠偏 / 停止 / 新建**：面板内直接对话；草稿按会话隔离，发送失败保留原文并可重试；运行中 Enter 走纠偏，空闲时 Enter 发送。
- **六个工具**：DSH 主对话里的 agent 可直接调用，见下表。

<a id="quickstart"></a>

## 快速开始

### 前置条件

1. **Kimi Code ≥ 2.7**，已登录（能运行 `kimi web` 即可）。
2. **DeepSeek Harness** 已安装，能打开 Web 界面（默认 `http://127.0.0.1:3080`）。本插件声明支持 `>=0.2.2-rc.5 <0.5.0-0`，并已按 **0.4.0-rc.2** 源码复核。
3. **Node.js ≥ 20**；DSH 0.4 自身的运行时要求以宿主为准。

### 安装

**方式 A：让 DSH 自己装（推荐）**

1. 克隆仓库到本地，例如 `~/dsh-use-kimi`：
   ```bash
   git clone https://github.com/facadefish/dsh-use-kimi.git
   ```
2. 在 DSH 里开启 Full access（安装插件需要写 profile）。
3. 对 DSH 说：*用 `plugin_manager` 的 `install_bundle` 安装 `~/dsh-use-kimi` 这个目录。*

**方式 B：手动点**

1. DSH 侧栏 → **插件** → **添加插件** → 选择本目录。
2. 确认列表出现 **Kimi 协同台 / dsh-use-kimi**，状态为启用。

**方式 C：从 GitHub Release 安装（不用克隆）**

1. 在 DSH 的 profile 里加包（profile 名默认 `web`，按你自己的改）：
   ```bash
   dsh plugin --profile web add https://github.com/facadefish/dsh-use-kimi/releases/download/v0.2.4/dsh-use-kimi-0.2.4.tgz
   ```
2. 重启 DSH，或在插件管理器里确认 **Kimi 协同台 / dsh-use-kimi** 已启用。

> 也可以打开 DSH 的 **插件 → 发现**，搜 `dsh-use-kimi` 一键安装（目录条目指向最新的 Release 包）。

安装后无需重启，侧栏「全局面板」会出现 **协同台** 入口。

### 第一次使用

1. 点侧栏 **协同台**。
2. 首次打开会自动发现本机 KAP；若未运行且「自动拉起」开启，会在后台执行 `kimi web --host 127.0.0.1 --port 0 --no-open --log-level error`。
3. 顶部出现「在线 · 实时更新」即连接成功，左列列出最近会话。
4. 想试审批：新建一个「人工审批」会话，让它写个文件，面板会弹出审批卡；点「拒绝」，文件不会落盘。

> 没有 Kimi 环境？插件会显示「未连接」并说明原因（找不到 token / 未发现实例）。这是预期行为，不是安装失败。

<a id="tools"></a>

## 六个工具

| 工具 | 用途 |
| --- | --- |
| `kimi_usage` | 账号、额度比例与重置时间、压力档位、模型分派建议 |
| `kimi_status` | 会话活动状态、待审批项、最近回合摘要 |
| `kimi_send` | 给已有会话发提示（可选等待结果） |
| `kimi_handoff` | 新建会话 + 发送任务（默认人工审批），可选等待并回传最终回答 |
| `kimi_approve` | 回答审批请求（`approved` / `rejected` / `cancelled`） |
| `kimi_cancel` | 停止当前回合（可选连带取消后台任务） |

示例：

```text
你：让 Kimi 把 scripts/ 里的日志按天切分，先写方案别动手。
DSH：→ kimi_handoff({ text: "把 scripts/ 里的日志按天切分，先写方案别动手", permissionMode: "manual" })
     → 会话已建；Kimi 请求写文件，面板弹出审批卡。
你：（在面板点「批准执行」）
DSH：→ kimi_status / 时间线里看到结果
```

<a id="how"></a>

## 工作原理

```text
┌──────────────────────────── DSH Host（Node 进程）────────────────────────────┐
│  lib/kap.js   发现/拉起 KAP，持有 server.token，封装 REST                    │
│  lib/ws.js    最小 RFC6455 客户端（KAP WS 要求 Authorization 头）            │
│  lib/hub.js   连接状态、会话缓存、单会话订阅、SSE 广播、领域操作             │
│  lib/routes.js  /kimi/api/*（state / events / sessions / timeline / 操作）   │
│  lib/tools.js   六个 kimi_* 工具                                             │
└───────────────┬──────────────────────────────────────────────┬──────────────┘
                │ REST + WebSocket（仅 loopback）              │ SSE（同源）
                ▼                                              ▼
     Kimi Code KAP 服务（127.0.0.1 随机端口）          浏览器里的 React 面板
                                                       侧栏入口 + main 面板
```

- **Host 独占凭据**：token 只在 Node 侧读取；浏览器只访问同源 `/kimi/api/*`。
- **按会话订阅**：KAP 的 WS 是会话级订阅，插件同一时刻只盯一个会话，切换时重新订阅，避免帧串台。
- **审批闭环**：面板的批准/拒绝通过 KAP `interactions` 接口回传，服务端确认后才更新卡片状态。

<a id="security"></a>

## 安全边界

- **token 不出 Host**：`~/.kimi-code/server.token` 只被 `lib/kap.js` 读取；前端 bundle、`/kimi/api/state`、SSE、DOM、localStorage/sessionStorage 都不含 token。
- **同源限制**：带外部 `Origin` 的请求一律 `403 cross-origin request rejected`。
- **审批不是装饰**：拒绝会真的阻止工具执行；插件不缓存「假成功」。
- **不写 profile**：插件不修改 DSH profile 的 `package.json` / `cordis.patch.yml`，安装由 DSH 插件管理器完成。
- **零第三方依赖**：Host 与 Client 都只用运行时自带能力，便于审计与离线安装。

<a id="config"></a>

## 配置

设置保存在 `~/.dsh/dsh-use-kimi/settings.json`（v0.1 的旧路径 `~/.dsh/kimi-bridge/` 仍会被读取一次，保存后自动写到新路径）：

```json
{
  "autoStart": true,
  "defaultModel": "",
  "defaultPermissionMode": "manual",
  "defaultCwd": "",
  "pollMs": 5000,
  "kimiBin": ""
}
```

| 字段 | 含义 |
| --- | --- |
| `autoStart` | 发现不到 KAP 时是否自动拉起 `kimi web` |
| `defaultModel` | 新建会话默认模型（空 = KAP 默认） |
| `defaultPermissionMode` | `manual` / `auto` / `yolo` |
| `defaultCwd` | 新建会话默认目录（空 = 当前 DSH 会话目录） |
| `pollMs` | 会话列表轮询间隔（1000–60000） |
| `kimiBin` | `kimi` 可执行文件路径（空 = 自动探测） |

<a id="faq"></a>

## 常见问题（FAQ）

**Q：一定要装 Kimi Code 吗？**
是。插件连的是本机 KAP 服务，不内置模型，也不代理登录。没有 Kimi 时可以读文档和截图，但面板会显示「未连接」。

**Q：和直接在终端用 `kimi` 有什么区别？**
终端是单机单会话；插件把 Kimi 接进 DSH，能同时看会话、接审批、并用工具让另一个 agent 派活。两者可以并存——终端里发的消息也会出现在面板。

**Q：token 会被前端看到吗？**
不会。前端只拿到会话、额度、时间线和设置；token 只在 Host 内存里使用。仓库里也没有任何 token。

**Q：为什么审批卡有时弹不出来？**
只有「人工审批（manual）」会话会挂起。`auto` / `yolo` 会话按设计直接执行；ACP 一次性子代理也会按配置自动放行，不经过人。

**Q：Windows / macOS / Linux 都能用吗？**
插件运行在 DSH 所在机器上，跟随 DSH 的平台；只要该机器能运行 `kimi web`，面板就能连上。

**Q：面板打不开 / 一直显示「正在连接」？**
先确认 DSH 里插件已启用，再访问 `http://127.0.0.1:3080/kimi/api/state`：返回 JSON 说明 Host 正常；返回 404 说明插件未加载。若 `status` 是 `offline`，检查 `kimi web` 是否能手动启动。

**Q：会话列表为什么不是实时的？**
正在看的会话本身是实时的（SSE）；列表是每 5 秒轮询一次，避免对 KAP 造成额外压力。

**Q：会收集数据吗？**
不会。插件只和你本机的 KAP 通信，没有遥测、没有外部上报。

<a id="limits"></a>

## 已知限制（v0.2 仍存在）

- 同一时刻只订阅一个会话：KAP 的 WS 按会话订阅，且 `item` / `turn` 帧不带会话 id。
- 会话列表是轮询（默认 5 秒），不是全量事件镜像。
- 图片/附件不渲染，只显示文本。
- 未实现：导出、分叉、归档、多实例、远程实例、桌面通知、一键简报。
- Kimi 账号有并发上限：`403 provider.auth_error` 会显示为提示条，不是插件故障。

<a id="roadmap"></a>

## 路线图

- [x] v0.1：连接发现、会话列表、实时时间线、审批卡、额度、六个工具
- [x] v0.2：P0 可信度修复、搜索/分页、加载更早回合、首屏三态、断连只读快照
- [x] v0.2.1：文档与命名统一、设置目录迁移、发布到 GitHub Release 与 DSH 插件市场
- [ ] 多会话并行订阅（等 KAP 帧携带会话 id）
- [ ] 附件与图片预览

<a id="docs"></a>

## 文档

| 文档 | 面向 |
| --- | --- |
| [使用说明书（HTML）](docs/GUIDE.html) | 第一次接触：类比、编号步骤、线框图、判断题自测、验收记录 |
| [插件详情](docs/DETAIL.md) | DSH 用户：连接方式、面板、审批边界、已知限制 |
| [架构说明](docs/ARCHITECTURE.md) | 二次开发者：目录结构、关键模块、扩展方式 |
| [DSH 兼容性](docs/COMPATIBILITY.md) | 用户与维护者：0.4.0-rc.2 接口审计与验证记录 |
| [更新记录](CHANGELOG.md) | 所有人：每个版本改了什么 |
| [贡献指南](CONTRIBUTING.md) | 想提 Issue / PR 的人 |

## 目录结构

```text
dsh-use-kimi/
├── index.js              # Host 入口：创建 Hub，注册路由与工具
├── client.js             # Client 入口：侧栏入口 + 主面板（React，无构建步骤）
├── lib/
│   ├── kap.js            # KAP 发现、拉起、REST 封装
│   ├── ws.js             # 最小 RFC6455 客户端（KAP WS 需要 Authorization 头）
│   ├── hub.js            # 连接状态、会话缓存、SSE 广播、领域操作
│   ├── routes.js         # /kimi/api/* 路由（含 SSE）
│   ├── tools.js          # 六个 kimi_* 工具
│   └── settings.js       # 设置读写
├── locale/{zh,en}.json   # 插件市场显示文案
├── docs/                 # 详情、说明书、架构、截图
├── cordis.patch.yml      # DSH bundle 入口
└── icon.svg
```

<a id="development"></a>

## 开发

没有构建步骤：`client.js` 由 DSH 的模块加载器直接加载，源码即产物。

```bash
# 测试与语法检查（无依赖）
npm test
node --check index.js
for f in lib/*.js; do node --check "$f"; done
node --check client.js
```

改 Host 代码后，用插件管理器「禁用再启用」即可热重载；改 `client.js` 会触发 DSH 的 client HMR 自动刷新。

详细模块职责与扩展方式见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 贡献

欢迎 Issue / PR：先读 [CONTRIBUTING.md](CONTRIBUTING.md)。如果这个插件帮你省下了切窗口的时间，点个 **Star** 是最直接的支持。

[![Star History Chart](https://api.star-history.com/svg?repos=facadefish/dsh-use-kimi&type=Date)](https://star-history.com/#facadefish/dsh-use-kimi&Date)

## 许可证

[MIT](LICENSE) © facadefish

## 相关

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — 插件宿主
- [Kimi Code](https://www.kimi.com/) — KAP 服务与 CLI
- [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) — DSH 插件精选列表
