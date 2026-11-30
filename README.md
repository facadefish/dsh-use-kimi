# dsh-use-kimi · Kimi 协同台

[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-6f42c1)](https://github.com/facadefish/dsh-use-kimi)
[![tags: dsh plugin](https://img.shields.io/badge/tags-dsh%20%7C%20plugin-2ea44f)](https://github.com/facadefish/dsh-use-kimi)

> 把本机的 **Kimi Code** 接进 **DeepSeek Harness（DSH）**：一个侧栏面板看会话、看实时时间线、审批准入；六个工具让 DSH 里的主对话直接给 Kimi 派活。

**English in one line:** `dsh-use-kimi` is a DSH plugin that bridges the local Kimi Code (KAP) service into a live sidebar panel with approvals, usage, and six agent tools. The bridge runs in the DSH host process; the browser never sees the KAP token.

![Kimi 协同台面板](docs/images/panel.png)

<sub>界面截图：账号昵称与额度数字已打码；布局为 v0.2 实机运行效果。</sub>

---

## 这是什么、解决什么问题

DSH 和 Kimi Code 原本是两条互相看不见的流水线：一边是你在用的 AI 开发环境，一边是终端里的 Kimi。这个插件把它们接成一条：

- **看得到**：Kimi 的回合、思考、工具调用、通知逐条流进 DSH 侧栏，不用切终端。
- **管得住**：`manual`（人工审批）会话里，Kimi 要写文件或执行命令时会停下来，面板弹出审批卡；点「拒绝」工具真的不执行、文件不落盘。
- **接得上**：DSH 主对话用 `kimi_handoff` 把任务交给 Kimi，交接后的每一步都在面板里，并标上「DSH 派活」。

它适合三类人：

| 你是谁 | 你能得到什么 |
| --- | --- |
| 同时用 DSH 和 Kimi 的人 | 一套界面同时管两个 agent，派活、审批、看进度不用切窗口 |
| 想把 Kimi 接进自动化流程的人 | 六个工具 + 一条本地 HTTP 路由，脚本/agent 都能调用 |
| 只想了解 Kimi 的人 | 不装 Kimi 也能读文档和截图，知道 KAP 能做什么 |

## 功能一览

- **连接健康**：自动发现本机 KAP 服务（token + 实例文件），必要时自动拉起 `kimi web`；断连 5 秒内变「未连接」，恢复后自动重连。
- **会话列表**：最近会话、活动状态、上回合结果、待审批标记；支持标题/目录搜索与分页加载。
- **实时时间线**：KAP WebSocket 事件经 SSE 转发到面板，按会话折叠成可读流；流式文字逐字刷新。
- **审批卡**：`manual` 会话的写文件/执行命令会挂起，面板展示工具名、目标路径、命令和过期倒计时；批准 / 拒绝 / 取消都会得到服务端确认后才更新状态。
- **额度与模型**：5 小时 / 7 天额度、重置时间、压力档位（充足 / 正常 / 偏紧 / 告急）、模型分派建议；数据来自 `/oauth/usage`，可与 `kap.mjs usage` 对账。
- **发送 / 纠偏 / 停止 / 新建**：在面板里直接与 Kimi 对话；草稿按会话隔离，发送失败可重试。
- **六个工具**：见下表，DSH 的 agent 在对话中可直接调用。

| 工具 | 用途 |
| --- | --- |
| `kimi_usage` | 账号、额度比例与重置时间、压力档位、模型分派建议 |
| `kimi_status` | 会话活动状态、待审批项、最近回合摘要 |
| `kimi_send` | 给已有会话发提示（可选等待结果） |
| `kimi_handoff` | 新建会话 + 发送任务（默认人工审批） |
| `kimi_approve` | 回答审批请求（approved / rejected / cancelled） |
| `kimi_cancel` | 停止当前回合 |

## 快速开始（DSH 用户）

### 前置条件

1. **Kimi Code ≥ 2.7**，并已登录（`kimi login`，能运行 `kimi web` 即可）。
2. **DSH** 已安装并可打开 Web 界面（`http://127.0.0.1:3080` 或你自己的地址）。
3. **Node.js ≥ 20**（DSH 自带运行时即可）。

### 安装

方式 A（推荐，让 DSH agent 装）：

1. 把本仓库克隆或下载到本地目录，例如 `~/dsh-use-kimi`。
2. 在 DSH 里开启 Full access（安装插件需要写入 profile）。
3. 对 DSH 说：*用 `plugin_manager` 的 `install_bundle` 安装 `~/dsh-use-kimi` 这个目录。*

方式 B（手动）：

1. DSH 侧栏 → **插件** → **添加插件** → 选择本目录。
2. 确认列表里出现 **Kimi 协同台 / dsh-use-kimi**，状态为启用。

安装后不需要重启 DSH，侧栏「全局面板」会出现「协同台」入口。

### 第一次使用

1. 点侧栏 **协同台**。
2. 首次打开会自动发现本机 KAP；如果没在运行，且设置里「自动拉起」开着，会在后台执行 `kimi web --host 127.0.0.1 --port 0 --no-open --log-level error`。
3. 顶部出现「在线 · 实时更新」即连接成功；左列会列出最近会话。
4. 点任意会话查看时间线；要试审批，请新建一个「人工审批」会话，让它写一个文件，面板会弹出审批卡。

> 没有 Kimi 环境？插件会显示「未连接」并说明原因（找不到 token / 未发现实例）。这是预期行为，不是安装失败。

## 安全边界

- **token 只在 Host 进程**：`~/.kimi-code/server.token` 只被 Node 侧的 `lib/kap.js` 读取；前端 bundle、`/kimi/api/state`、SSE、DOM、localStorage/sessionStorage 都不包含 token。
- **同源限制**：面板只访问同源 `/kimi/api/*`。带外部 `Origin` 的请求一律 `403 cross-origin request rejected`；不校验登录态是因为它只监听 loopback，且浏览器无法跨源读取。
- **审批不是装饰**：拒绝会通过 KAP `interactions` 接口回传，工具不会执行；插件只在服务端确认后更新卡片。
- **不写 profile**：插件不修改 DSH profile 的 `package.json` / `cordis.patch.yml`，安装由 DSH 的插件管理器完成。

## 配置与数据

设置保存在 `~/.dsh/kimi-bridge/settings.json`（沿用 v0.1 路径，升级不丢配置）：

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

## 文档

| 文档 | 面向 |
| --- | --- |
| [使用说明书（HTML）](docs/GUIDE.html) | 第一次接触：类比、编号步骤、线框图、判断题自测、验收记录 |
| [插件详情](docs/DETAIL.md) | DSH 用户：连接方式、面板、审批边界、已知限制 |
| [架构说明](docs/ARCHITECTURE.md) | 二次开发者：目录结构、关键模块、扩展方式 |
| [更新记录](CHANGELOG.md) | 所有人：每个版本改了什么 |
| [贡献指南](CONTRIBUTING.md) | 想提 Issue / PR 的人 |

## 目录结构

```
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

## 开发

本插件没有构建步骤：`client.js` 由 DSH 的模块加载器直接加载，源码即产物。

```bash
# 语法检查（无依赖）
node --check index.js
for f in lib/*.js; do node --check "$f"; done
node -e "new Function(require('fs').readFileSync('client.js','utf8'))"

# 装到本机 DSH 后，改 Host 代码用插件管理器禁用再启用即可热重载；
# 改 client.js 会触发 DSH 的 client HMR 自动刷新页面。
```

详细模块职责与扩展方式见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 已知限制（v0.2 仍存在）

- 同一时刻只订阅一个会话：KAP 的 WS 按会话订阅，且 `item` / `turn` 帧不带会话 id；切换会话会重新订阅，旧会话不保留实时流。
- 会话列表是轮询（默认 5 秒），不是全量事件镜像；正在看的会话本身是实时的。
- 图片/附件不渲染，只显示文本。
- 未实现：导出、分叉、归档、多实例、远程实例、桌面通知、一键简报。
- Kimi 账号有并发上限：`403 provider.auth_error` 会显示为提示条，不是插件故障。

## 许可证

[MIT](LICENSE) © facadefish

## 相关

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — 本插件运行的宿主
- [Kimi Code](https://www.kimi.com/) — KAP 服务与 CLI
