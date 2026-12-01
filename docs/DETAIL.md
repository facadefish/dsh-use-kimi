# Kimi 协同台 · dsh-use-kimi

把本机的 **Kimi Code**（KAP 协议服务，`kimi` ≥ 2.7）接进 DeepSeek Harness：一个侧栏面板看会话、看实时时间线、审批写文件/执行命令，六个工具让 DSH 主对话直接给 Kimi 派活。

> 首次使用请先读配套的[使用说明书](GUIDE.html)：生活类比、编号步骤、CSS 线框图、判断题自测、验收记录。

## 它解决什么

DSH 和 Kimi 原本是两条互相看不见的流水线。这个插件把它们接成一条：

- **看得到**：Kimi 的回合、思考、工具调用、通知，逐条流进面板，不用切终端。
- **管得住**：`manual` 会话里，Kimi 要写文件或执行命令时会停下来，面板弹出审批卡，点「拒绝」工具真的不执行、文件不落盘。
- **接得上**：DSH 主对话用 `kimi_handoff` 把一段任务交给 Kimi，交接后的每一步都在面板里。

## 连接方式（Host 侧）

1. 读 `~/.kimi-code/server.token` 与 `~/.kimi-code/server/instances/*.json`；
2. 逐个实例带 token 请求 `GET /api/v1/kap.md`，200 才算活着（只认应答，不认文件）；
3. 一个都不通且开启「自动拉起」时，后台执行 `kimi web --host 127.0.0.1 --port 0 --no-open --log-level error`，轮询发现结果；
4. REST 走 `{code,msg,data}` 信封；事件走 `/api/v1/ws`（需要 `Authorization` 头，所以 Host 内置了一个最小的 RFC6455 客户端）；
5. 浏览器只访问同源 `/kimi/api/*`，**拿不到 token**（token 不进前端 bundle、不进 localStorage、不进日志）。

## 面板

- **左列**：账号 + 5 小时/7 天额度条 + 压力档位；会话列表（活动状态、上回合结果、待审批标记）；「跟随最新」开关。
- **右列**：会话头（标题、审批模式、模型、目录）→ 时间线（用户消息 / 思考 / 工具调用 / 回复 / 通知）→ 审批卡 → 输入框（发送 / 纠偏 / 停止）。
- **设置**：自动拉起、默认模型、新建会话的默认审批模式、默认工作目录、列表轮询间隔、kimi 路径。

时间线归约在浏览器里做：Host 把 KAP 原始帧原样转发（SSE），前端把 `turn` / `item` / `item_delta` / `interaction` / `notice` 折叠成可读内容；SSE 断了自动退化为 2.5 秒轮询。

## 工具

| 工具 | 用途 |
| --- | --- |
| `kimi_usage` | 账号、额度比例与重置时间、压力档位、模型分派建议 |
| `kimi_status` | 会话活动状态、待审批项、最近回合摘要 |
| `kimi_send` | 给已有会话发提示（可选等待结果） |
| `kimi_handoff` | 新建会话 + 发任务（默认 `manual` 审批）|
| `kimi_approve` | 回答审批请求（approved / rejected / cancelled）|
| `kimi_cancel` | 停止当前回合 |

## 审批的真实边界（别踩坑）

- 只有 `permission_mode: "manual"` 的会话会把工具调用挂起等审批；`auto` / `yolo` 直接执行，**不弹**。
- DSH 的 ACP 一次性子代理是按配置自动 allow/reject 的，永远不会把审批弹给人；要人审只能走 KAP manual 会话。
- 回答审批用 `POST /api/v1/sessions/{sid}/interactions/{iid}`，`{kind:"approval",decision:"approved"}`。
- `40902`（已结束）/ `41001`、`41002`（已过期）/ `40404`（不存在）一律视为「卡片失效」，界面标记过期，不重试。

## 设置与数据

- 设置：`~/.dsh/dsh-use-kimi/settings.json`（v0.1 的 `~/.dsh/kimi-bridge/` 仍可被读取一次）
- 不写 profile 的 `package.json` / `cordis.patch.yml`，不在 profile 目录跑包管理器。
- 路由前缀 `/kimi/api`（全局唯一；重复会让整棵插件树启动失败，所以注册都在 `ctx.effect` 内并返回清理）。

## 已知限制

- 同一时刻只订阅一个会话（KAP 的事件 socket 按会话订阅，且 `item` / `turn` 帧不带会话 id）。切换会话会重新订阅，旧会话不保留实时流。
- 会话列表是 5 秒轮询（可在设置里改），不是全量事件镜像；正在看的会话本身是实时的。
- 图片/附件不渲染，只显示文本；导出、分叉、归档留到 v1。
- Kimi 账号有并发上限，`403 provider.auth_error` 会被如实显示为黄条，不是插件故障。