# 更新记录

遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 0.5.0 — 未发布

完整版（B1 诊断与自检 + B2 可选 KAP 续接 + 安装器 + 并行多会话订阅）。

### 新增

- **`GET /kimi/api/selfcheck` 只读诊断**：一次返回 7 项检查——`kimiVersion`（`kimi --version`）、`acpInitialize`（临时 `kimi acp` 只做 `initialize`，不建会话、不 prompt）、`acpLogin`（按凭据文件判断，不冒认登录成功）、`kapLogin` / `kapUsage`（经本机 `kimi web` 的只读 OAuth 接口）、`settingsDir`（`settings.json` 可解析）、`dshProfile`（当前 DSH profile/运行时版本）。每项返回 `ok`/`warn`/`fail`/`unknown` 与可读说明；整体 `ok` 仅表示没有 `fail`。
- **面板「诊断与自检」**：设置区底部一键运行、逐项状态圆点与说明、复制完整 JSON 报告；结果只在本地展示，不上传。
- **只读与保密保证**：自检不创建 `settings` 目录、不改写 `settings.json`、不拉起 `kimi web`；报告不含 token、凭据内容或 Authorization 头，也不含会话正文或用户输入；版本 stderr、ACP 错误 data 以及所有 `facts` 字符串（含成功响应里的账号/agent 字段）统一递归脱敏（`tests/selfcheck.test.mjs` 覆盖）。
- **KAP 可选续接（默认关闭）**：设置里开启 `kapContinuationEnabled` 后，面板可只读列出本机 `kimi web` 的 Kimi 会话，并显式选择一个导入为新的协同线程。导入必须成功执行 `session/load` 并接收原会话回放，**失败即回滚，绝不回退到 `session/new` 新建替代会话**；回放内容按 400 项 / 60000 字符 / 完整载荷 UTF-8 200000 字节（含元数据）上限保存在线程里，读取出口也会对旧持久化回放重新按完整载荷裁剪，可在面板展开查看。
- **KAP 只读与开关边界**：未开启时 `kapStatus` 返回 `disabled`，`/kimi/api/kap/*` 全部拒绝，不探测、不读取 token、不启动 `kimi web`；开启后只读调用 `/api/v1/sessions` 与 `/api/v1/sessions/<id>`，不向 KAP 发送任何 prompt。
- **安装器**：`node bin/install.mjs [--profile web] [--pack] [--dry-run] [--dsh "pnpm dsh"]` 把“链接本目录”或“先 npm pack 再装 tarball”的 DSH CLI 命令封装成一条；只委托 `dsh plugin add`，不直接改 DSH 文件。
- **并行多会话订阅（可行性已验证）**：同一 DSH 会话内不同线程各自持有独立 ACP 子进程与串行泵，可同时运行；SSE 订阅按 DSH 会话隔离，不会把 A 会话的事件发给 B 会话（`tests/parallel.test.mjs` 覆盖）。实现范围不含跨 DSH 会话并行监控或独立守护进程。

### 验证状态

- `npm test` 87/87 通过（按文件：`manager.test.mjs` 25、`v041-review.test.mjs` 20、`kap.test.mjs` 13、`selfcheck.test.mjs` 10、`install.test.mjs` 6、`client-contract.test.mjs` 5、`manifest.test.mjs` 5、`parallel.test.mjs` 2、`plugin-smoke.test.mjs` 1）。

## 0.4.1 — 2027-01-01

协同体验补全版（按 v0.5 方案「v0.4.1 阶段」实现，零新增 DSH API 依赖）。

### 新增

- **`kimi_followup` 工具**（第 6 个模型工具）：在同一条 Kimi 线程追加任务/追问（保留上下文），不换线程；参数 `taskId`（必填）、`prompt`（必填）、`title`、`wait`（秒，默认 0，上限 900）；只向调用方当前 DSH 会话自己的线程追加，跨会话拒绝；忙碌时如实返回 `queued`、`busy`、`blockedByTaskId`、`queuePosition`，不取消在跑任务。`kimi_handoff` 不再有 `kind` 参数（`followup` 走独立工具）。
- **线程配置运行时切换**：`updateThreadConfig` 在 Kimi 会话在线且空闲时调用 `session/set_config_option` 立即生效并逐项回读校验，未知模型/不支持的思考档拒绝并保持原配置；部分生效时自动回滚到切换前的实际值，失败详情含 `expected`/`actual`/`rollback`（`lib/routes.js` 的 `fail()` 透传 `err.details`）。会话忙碌或离线时只保存期望值，在下次任务启动时应用；面板分别显示「实际生效」与「待生效（下一次任务应用）」。
- **工具轨迹详情**：任务按 `toolCallId` 合并乱序的 `tool_call` / `tool_call_update`（含先 update 后 call），已结束的工具不会被迟到的 `pending` 降级；保留命令/路径等输入、状态、输出摘录与位置；`rawInput` 超长截断（单工具原始输入 16000、内容 8000、content JSON 32000、单任务工具总计 160000 字符；超出时从最早的工具起清空详情并标记 `omittedDetail`，面板按中英 locale 显示「较旧工具详情已省略」；被整体省略的旧工具聚合成一条带 `omittedCount` 的计数标记，多轮预算只增不减，被驱逐的工具留下有界 tombstone，不会被迟到事件复活；单个超大 content 截断后再按实际序列化长度兜底到上限内；之后仅改状态的更新不会抹掉省略标记）。面板工具行可展开看详情并复制；任何预算清理都会广播完整工具列表。
- **重发/重试元数据**：重发任务带 `resendOf`、`rootTaskId`、`revision`（同根递增），面板显示「重发 vN」标签（悬停提示原任务 `rootTaskId`），工具视图显示「重发第 N 版（原任务 …）」。
- **`kimi_status` 更完整**：不传 `taskId` 时返回当前线程最近任务摘要（`limit` 默认 5、上限 50），含 `attempt`/`rootTaskId`/`revision`/`resendOf`/队列信息。
- **开始页入口**：右侧栏「开始」页新增「Kimi 协同」卡片（`guide` 条目，中英双语），无需等待任务事件自动展开即可手动打开协同面板。

### 修复 / 调整

- `kimi_handoff` 移除 `kind` 参数（`followup` 由新工具承担），避免“换线程追问”的语义混乱。
- 面板配置失败提示升级为：期望 → 实际 → 是否已回滚（`已回滚到切换前`/`回滚失败`）；用量条下方新增独立的「评审者」行（单评审者 Kimi Code 标签），与线程切换标签、配置区分离。
- 面板追问在有活动线程时以 `kind:'followup'` 提交（无线程时 `handoff`），与 `kimi_followup` 同样走 `submitTask` 在线程内按到达顺序排队。
- 客户端剩余硬编码中文全部改走 locale 词典（`ZH`/`EN` key 完全一致），时间/压力/审批按钮/工具提示/错误提示均支持中英切换；配置错误提示改用主题错误色变量。
- 第三轮复审边界修复：只对终态工具留驱逐 tombstone（非终态工具被驱逐后仍能接收迟到的完成更新），`seenByOtherTask`/`belongsToBackground` 同时检查 `evictedTools`（旧任务只剩 tombstone 时迟到事件不会进入下一任务）；已持久化的 v0.4.1 工具在加载规范化时重新执行单项 `content` 上限；配置提示框背景改用主题变量（移除 `rgba` 硬编码）。
- 第四轮复审边界修复：无活动任务的后台更新同样忽略任意已完成任务 tombstone 里的工具 id（迟到 `pending` 不会在后台区复活旧工具）；加载旧 v0.4.1 存储时清理已持久化的中文省略文案（工具 `contentText` 后缀与省略标记 `title`），并从旧标题回填结构化 `omittedCount`，规范化保持幂等。

### 验证状态

- `npm test` 52/52 通过（含四轮复审回归共 19 项：工具模型侧渲染与 `execute()` 暴露队列/忙碌/超时且以当前状态为准、驱逐 tombstone 仅限终态且跨任务归属检查、无活动任务的后台更新忽略旧任务 tombstone、非终态驱逐后可接收完成、旧数据 `content` 重新限额、旧存储中文省略文案清理与 `omittedCount` 回填、聚合省略计数单调、旧 `resendOf` 链合并及已有家族幂等保留、评审者行独立静态 seam 且配置区无评审者、中英词典对齐与主题色变量、省略标记文案走 locale、开始页入口）；`docs/COMPATIBILITY.md` 已补 v0.4.1 段。
- 真实 DSH 0.4.0-rc.2 Web 隔离验收（2027-01-01 01:10–01:30，独立 `DSH_HOME`/`DSH_USE_KIMI_HOME` + 3099 端口，`tests/fake-kimi.mjs` 作为 ACP 后端）：右侧栏「开始」页卡片打开面板、额度条、线程与任务卡、底部追问、模型下拉在线生效、工具详情展开/复制、审批卡拒绝、编辑重发（新任务 `重发 v2`）逐项通过。真实 `kimi acp` 在本机验收窗口被账号级并发限制拒绝（`provider.auth_error: Concurrency limit triggered`，与插件无关，见 `docs/COMPATIBILITY.md` 风险 4），待额度恢复后复验。

## 0.4.0 — 2026-12-31

ACP 主线 + 右侧「协同清单」改造版。

### 新增

- **ACP 客户端**（`lib/acp.js`）：按需 `spawn kimi acp`，`initialize` → `session/new` / `session/resume` → `session/set_mode`（显式 `default` 并回读校验）→ `session/prompt`；处理 `session/update`（文本/思考/工具调用/计划/模式/用量）与反向 RPC（文件读写、终端、权限审批）；空闲回收与进程树结束。
- **协同线程与任务清单**（`lib/threads.js`、`lib/manager.js`）：按 DSH 会话持久化到 `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json`；记录交出的 prompt、尝试历史、Kimi 进度、工具轨迹、返回结果与状态；同线程串行、重启恢复/回退、取消/重试/重发（新尝试）。
- **右侧「Kimi 协同」面板**（`client.js`）：DSH 0.4 右侧栏 tab（`sidebarRightTabs.register` + `sidebar.right.pane.tab` slot）；任务卡时间线、可编辑重发、审批卡（按 `options[].kind` 渲染、回传原始 `optionId`）、底部输入追问、模型/思考/模式选择、设置区、自动展开定位。
- **五个模型工具**：`kimi_handoff`（含 `wait` 可选等待）、`kimi_status`、`kimi_wait`（超时如实返回仍在等待）、`kimi_cancel`（只停当前回合）、`kimi_usage`（只读）。
- **`default` 安全模式回读**：`session/new` 继承的 `auto` 会被显式改为 `default`，回读不一致则 fail closed，不在未知模式下发 prompt。
- **同源 `/kimi/api/*` 路由**：`state`、`settings`、`usage`、`events`(SSE)、`threads/...`、`tasks/...`、`permissions/:id/resolve`；Origin 校验、请求体上限 1 MB。
- **只读额度**（`lib/usage.js`）：读取运行中 `kimi web` 的只读 OAuth 接口；离线/未登录返回 `available:false`，不自动拉起 `kimi web`，token 不出 Host。
- **零依赖测试**：`tests/fake-kimi.mjs` 假 ACP 服务端 + `manager.test.mjs`、`manifest.test.mjs`、`plugin-smoke.test.mjs`、`client-contract.test.mjs`（`npm test` 28/28）。
- **安全与恢复加固**（按复审补）：SSE 按 DSH 会话隔离、审批需每连接签发并按会话绑定的面板 token 且无 Origin 的写请求被拒、模型侧视图剥离审批 id/options、模型不可切 `auto`/`yolo`、`session/load`/`resume` 回放与后台/迟到更新隔离（后台消息分片后续进入仍归后台）、客户端丢弃切换会话后的过期响应、初始化失败结束子进程、`usagePollSeconds: 0` 正确禁用轮询（含启动查询）、实例端口校验。

### 移除 / 破坏性变更

- 移除 KAP 主通道：`lib/kap.js`、`lib/ws.js`、`lib/hub.js` 与旧的 KAP 会话浏览面板；插件不再自动拉起 `kimi web`。
- 移除工具 `kimi_approve`、`kimi_reply`、`kimi_sessions`；不再提供全部 Kimi Code 会话列表。审批只由右侧面板的审批卡回答。
- 旧 KAP 设置键（`autoStart`、`pollMs`、`defaultPermissionMode`）被忽略；新设置含 `kimiBin`、`defaultModel`、`defaultThinking`、`defaultMode`、`defaultCwd`、`idleMinutes`、`usagePollSeconds`。
- `engines.dsh` 收紧为 `>=0.4.0-rc.2 <0.5.0-0`（右侧栏 tab 为 DSH 0.4 API，不做旧版降级）；`engines.node >= 20`。
- 文档全面重写：`README.md`、`README.en.md`、`docs/DETAIL.md`、`docs/ARCHITECTURE.md`、`docs/COMPATIBILITY.md`、`docs/GUIDE.html`。

### 验证状态

- 零额度自动化测试 28/28 通过；真实 `kimi acp` 手测（会话创建、模式设置、prompt 流、写文件审批允许后成功）完成；真实 DSH Web 加载验证与发布待完成，见 `NOTES.md`。

## 0.2.4 — 2026-12-31

DSH 0.4 兼容性版本。

### 兼容与修复

- **声明宿主范围**：`engines.dsh` 改为 `>=0.2.2-rc.5 <0.5.0-0`，DSH 0.4.0-rc.2 启动预检放行，同时保留 0.2.2 起全部已审计版本。
- 按 DSH 0.4.0-rc.2 源码逐项复核 Host、Client、bundle、locale 与六个工具 API；0.4 变更的 `input-trigger`、`client-commands`、`cordis-std-timer` 均不涉及本插件；兼容性结论见 `docs/COMPATIBILITY.md`。
- 在真实 DSH 0.4.0-rc.2（Web，隔离 profile）上复核：无激活告警、六个 `kimi_*` 工具注册、`/kimi/api/state` 认证后返回正常、客户端模块进入启动图且脚本可下载通过 `node --check`。
- 新增 `test/manifest.test.js`：校验 `package.json` 的 `engines.dsh` 与 0.4 兼容线、`version` 与 CHANGELOG 对齐，并按 DSH 兼容性检查的 `includePrerelease` 语义验证区间包含 0.4.0-rc.2。

- 按 DSH 0.3.0-rc.4 源码逐项复核 Host、Client、bundle、locale 与工具 API；补充 `dsh.manifestVersion`、根图标和 patch 导出，兼容性结论见 `docs/COMPATIBILITY.md`。
- 修复显式 `defaultCwd` 被 DSH 当前工作目录覆盖的问题；现在仅在该设置为空时回退到 DSH 目录。
- 修复插件停止后异步发现仍可能重建 KAP 连接，以及已删除/归档会话被“加载更多”缓存重新带回列表的问题。
- 修复未来的额度重置时间被显示成“刚刚后重置”的问题。

### 工程

- 新增零依赖 `node:test` 测试，覆盖上述回归与额度窗口纯函数；`npm test` 可直接运行。
- README 安装方式更正：方式 C 改为从 GitHub Release 安装（`dsh plugin --profile web add <v0.2.4 tarball>`）；本包未发布到 npm，旧文案中的 `add dsh-use-kimi` 会 404。

## 0.2.3 — 2026-12-15

DSH 0.3 兼容性版本。

### 变更

- **声明宿主范围**：`engines.dsh` 改为 `>=0.2.2-rc.1 <0.4.0-0`，DSH 0.3 启动时的兼容性预检能正确判断本插件受支持，而不是按“无声明”放行。
- 在真实 DSH 0.3.0-rc.2（Web，隔离 profile）上复核：`/kimi/api/state` 返回在线状态，KAP 连接、SSE、六个工具与侧栏面板均正常；0.3 仍提供 `dsh-client-ui-conversation` 与 `dsh-client-ui-sidebar-right`，客户端注入无需改动。

## 0.2.2 — 2026-12-01

修复面板在极矮或高度不确定的容器里塌成一条顶栏的问题。

### 修复

- **面板自带高度兜底**：主面板挂载时量一次宿主给出的可见区域，把结果写成内联高度；宿主高度不可信（中间态、抽屉切换、极矮窗口）时回退到视口高度。做法借鉴 Kimi 自带 webui：外壳高度确定，每层 `min-height:0` 加 `overflow` 裁剪。
- **后台标签页也能量高**：`requestAnimationFrame` 在不可见的标签页里会被完全挂起，现在挂载时先同步量一次，不可见时用 `setTimeout` 代替动画帧，并在 `visibilitychange` 时重新校准。
- **根节点更换后重新适配**：首屏加载态与正常态是两棵 DOM，钩子改用 ref 回调加 state 追踪节点，节点换掉后会重新量一次。

## 0.2.1 — 2026-12-01

一次「把名字真正统一、把发布打通」的收尾版本。功能与 0.2.0 相同，变化全部集中在命名、文档与分发。

### 变更

- **命名统一**：英文侧 UI 与文档从「Kimi Bridge」统一为「Kimi Workbench」（sidebar entry、面板标题、启动失败提示、英文 README 标题）。
- **设置目录迁移**：设置从 `~/.dsh/kimi-bridge/` 迁到 `~/.dsh/dsh-use-kimi/`。读取时若新路径不存在会自动回退读旧文件一次，写入永远走新路径，升级不会丢设置。
- **安装方式补齐**：README 中英文都新增「从 npm 安装」（`dsh plugin --profile web add dsh-use-kimi`），不再要求先克隆仓库。
- **发布渠道**：开始向 npm 与 DSH 插件市场（awesome-dsh-plugin 目录）分发，仓库补充 `screenshots.json` 与 PNG 图标资源。

### 文档

- `docs/GUIDE.html` 的版本口径由 v0.1 更新为 v0.2。
- 设置路径在 README / DETAIL / GUIDE 三处同步更新。

## 0.2.0 — 2026-11-30

以真实用户视角评审（首次使用 / 日常高频 / 异常失败三类场景）后的一次体验重做。功能能力不退化，重点修「操作可信度」与「高频效率」。

### 修复（P0）

- **审批结果只认服务端回执**：批准 / 拒绝 / 取消只有服务端确认成功才提示成功；失败原因常驻审批卡并提供「刷新审批状态」，不再出现「失败却弹已批准」。
- **切换会话的竞态**：时间线请求带代次号，旧响应不会再覆盖新会话；发送 / 纠偏 / 审批都显式绑定当前会话 id。
- **草稿按会话隔离**：切走再切回，草稿还在；草稿不会再跟着「跟随最新」跑到别的会话。

### 新增与改进

- 视觉系统重做：48px 顶栏、288px 会话栏、840px 内容列；统一字号（正文 13px / 辅助 11.5px）、留白与分隔线；全部颜色只使用 DSH 主题变量。
- 额度卡：已用 / 剩余双行、进度条、相对重置时间、更新时刻、过期提示、卡内刷新按钮；压力档位徽章（充足 / 正常 / 偏紧 / 告急 / 未知）。
- 会话列表：搜索框（标题 / 目录）、分页「加载更多」、「已显示 N / 共 M」、待审批分组、空态 / 离线态 / 无匹配态三套文案。
- 首屏三态：加载中（骨架屏）、加载失败（原因 + 重新加载 + 重新连接）、正常；SSE 降级为轮询时显示黄条并可重试。
- 时间线：流式文字增长时自动跟随底部；离开底部显示「回到最新 · N」；支持「加载更早的回合」；思考 / 工具卡默认折叠，点击展开全文。
- 审批卡：工具名、操作目标、命令 / 文件路径、秒级倒计时；过期自动禁用；按钮文案改为「批准执行 / 拒绝此操作 / 取消等待」。
- 输入区：Enter 发送 / Shift+Enter 换行（运行中 Enter 走纠偏）；发送按钮运行中禁用、纠偏空闲时禁用；常驻「发送到：会话名」；发送失败显示常驻黄条 + 重试 / 丢弃。
- 设置页与新建会话页改为分组 sheet，说明文案完整；审批模式显示本地化名称。
- 中英文文案补全（约 130 个键），不再有硬编码中文。

### 文档

- 新增英文 README（`README.en.md`），中英双语互链；两者都补齐徽章、目录、工作原理图、FAQ、路线图与 Star 趋势，便于在 GitHub 与搜索引擎被发现。
- README 增加「为什么需要它 / 现在 vs 以前」对照表与最小可复现示例，缩短首次理解路径。

### 工程

- Host 新增会话分页（`POST /kimi/api/sessions/more`）与会话搜索（`GET /kimi/api/sessions?q=`，KAP 全局搜索不可用时自动退化为本地过滤）。
- 时间线支持 `?before=` 向前翻页（`before_ordinal`）。
- 断连检测与自动恢复保持不变：健康探针 5 秒一次，离线后自动重新发现 / 拉起。

## 0.1.0 — 2026-11-30

首个可用版本。

- DSH 侧栏面板：连接状态、额度、会话列表、实时时间线、审批卡、发送 / 纠偏 / 停止、新建会话、设置。
- `/kimi/api/*` 同源路由与 SSE 事件流。
- 六个工具：`kimi_usage`、`kimi_status`、`kimi_send`、`kimi_handoff`、`kimi_approve`、`kimi_cancel`。
- KAP 自动发现与 `kimi web` 自动拉起；最小 RFC6455 WebSocket 客户端。
- 使用说明书 `docs/GUIDE.html` 与插件详情 `docs/DETAIL.md`。
