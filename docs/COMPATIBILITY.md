# DSH 兼容性审计

## 范围与结论

审计目标为 DeepSeek Harness **0.4.0-rc.2**（源码标签 `dsh-v0.4.0-rc.2`，提交 `29eacede`），覆盖本插件的 Host 入口、浏览器入口、bundle patch、locale、六个工具以及 `package.json`。

结论：当前使用的 DSH API 均仍存在，签名与必填字段匹配；未发现导致插件无法加载的失效或改名 API。`engines.dsh` 更新为 `>=0.2.2-rc.5 <0.5.0-0`，包含 0.4.0-rc.2 及已审计的 0.2.2–0.3 版本，不扩大到尚未审计的 0.5。

0.3.0-rc.4 的逐项审计记录保留在文末历史章节。

## 逐项核对

| 插件使用点 | DSH 0.4.0-rc.2 现行定义 | 结果 |
| --- | --- | --- |
| `index.js` 导出 `name`、`inject`、`apply` | Cordis 插件入口仍按这些字段加载；`inject = ['webServer', 'tools']` 声明必需服务 | 匹配 |
| `ctx.effect()` 管理连接、路由与工具生命周期 | DSH 要求注册项进入 effect，并返回 disposer | 匹配；停止期间异步发现完成后的重连竞态已在 0.2.4 前修复 |
| `ctx.webServer.register({ kind: 'prefix', path, handler })` | `packages/host/webserver/src/index.ts` 保留 `WebRoute`，支持 `exact` / `prefix`；`auth` 省略时默认为 `required` | 匹配，路由继续使用宿主默认认证（`/kimi/api` 无凭据返回 401） |
| `ctx.tools.register(definition)` | `packages/core/tools/src/contracts.ts` 要求 `name`、`description`、`parameters`、`execute` 和强制 `output`；`output.schema` 与 `output.render(args, value)` 均保留；0.4 `defineTool` 生成同形对象，注册表接收普通 `ToolDefinition` | 六个工具均提供必填字段，render 返回 text content blocks |
| `window.__ModuleLoader__.load({ id, factory })` | `packages/util/package-manifest/src/client-module.ts` 与 `packages/client/modules` 保留该注册协议 | 匹配；`id` 与包名一致，`require('react')` 属于宿主基线 |
| Client 导出 `{ inject: ['slots', 'locale'], apply }` | 动态客户端仍由 Cordis 注入服务并执行 `apply` | 匹配 |
| `ctx.locale.register(ns, locale, dict)`、`ctx.locale.bind(ns)` | `packages/client/locale/src/client/index.ts` 保留单语言 register overload 与 bind | 匹配；`zh`、`en` 两种注册形式有效 |
| `ctx.slots.inject('sidebar.panellist', ...)` | `packages/client/ui-sidebar` 声明 root-scoped list；注册项支持 `id`、`order`、`label`、`locale` | 匹配 |
| `ctx.slots.inject('main', ...)` | `packages/client/ui-layout` 声明 root-scoped keyed slot，使用 `key` 选择主面板 | 匹配；`key` 与侧栏 `id` 同为 `dsh-use-kimi` |
| `dsh.client.inject` 中的三个包 | 三个包在 0.4.0-rc.2 中均存在；该字段是 informational package dependencies，不是 Cordis service inject | 匹配 |
| `cordis.patch.yml` 的 `insert` / `id` / `name` / `config` | profile composer 仍从 `dsh.bundle.patch` 读取一个或多个 patch 文件，再应用插入项 | 匹配；自引用包名 `dsh-use-kimi` 可解析到根入口 |
| `locale/{zh,en}.json` 的 `meta.title`、`description`、`detail` | 插件显示元数据仍支持本地化标题、简介和详情文档 | 匹配；`docs/DETAIL.md` 存在 |

## Manifest 与版本

- `name`、`version`、`main`、`exports['.']`、`exports['./client']`、`dsh.bundle.patch`、`dsh.client.platform = 'web'` 均符合当前读取方式。
- `dsh.manifestVersion = 1` 继续有效，显式声明当前 manifest 格式。
- 新增根字段 `icon = './icon.svg'`；保留 `exports['./icon']`，两种现行图标读取方式都可用。
- `exports['./cordis.patch.yml']` 继续与 DSH 官方 bundle 的公开导出约定一致。profile 启动器仍会按包根目录下的相对路径直接读取 patch。
- DSH 的兼容性检查使用 `includePrerelease: true`；`engines.dsh` 存在时只按它判断，peerDependencies 不参与。已用其实际 `evaluatePluginCompatibility()` 验证 0.4.0-rc.2 通过，并验证 0.5.0-rc.1 被拒绝。
- 插件自身声明 Node `>=20`。DSH 0.4.0-rc.2 根 manifest 另要求 `^24.22.3 || >=26.13.1`，实际运行时以宿主较严格的要求为准。

## 0.4 破坏性变更核对

DSH 0.4.0 起 `docs/upgrade-guide/v0.4.0-rc.2` 所列变更中与本插件相关的项：

| 0.4 变更 | 本插件是否使用 | 结果 |
| --- | --- | --- |
| `cordis-associate-colon`（服务键冒号化，旧点号键在 0.4 临时归一化） | 否（未 inject `connection`/`timer` 等带命名空间键） | 无需改动 |
| `input-trigger`（`ui-input-trigger` 不再提供 `inputTriggers`，迁到 `dsh-client-input-trigger`） | 否 | 无需改动 |
| `client-commands`（`ui-commands` 迁移） | 否 | 无需改动 |
| `cordis-std-timer`（`timer` → `std:timer`） | 否 | 无需改动 |
| `tool-registry-selector` / `agent-request-finish-event` / `workspace-environment` | 否（工具只做 `ctx.tools.register`，不读 workspace 存储，不监听 agent 请求事件） | 无需改动 |
| Web 认证（`connection.admit` 取代 `requestRejection`） | 路由使用宿主默认 `auth: 'required'`，不自行调用连接认证 API | 匹配 |

## 本次修复的脱节与缺陷

这些问题不属于 DSH API 改名，但会影响升级后的实际行为：

1. `defaultCwd` 现在优先于 DSH 当前工作目录；只有设置为空才回退到 DSH，再回退到进程目录。
2. 插件停止后，尚未完成的 KAP 发现会直接返回，不再设置在线状态或重新打开 socket。
3. 删除或归档会话时同步清理 `sessionsExtra`，后续首页轮询不会复活旧会话。
4. 未来的额度重置时间按未来时长格式化，不再错误显示为“刚刚”。

## 验证记录

- `npm test`：`node:test` 全量通过（含新增 `test/manifest.test.js` 的宿主范围与版本一致性断言）。
- DSH 实际兼容性函数：以 runtime `0.4.0-rc.2` 调用 `evaluatePluginCompatibility()` 返回 `undefined`，表示没有未满足要求；`0.5.0-rc.1` 返回未满足要求。
- 隔离 profile 完整加载（DSH 0.4.0-rc.2 Web）：无本插件激活告警，六个 `kimi_*` 工具注册未触发 schema 校验错误。
- `GET /kimi/api` 无凭据返回 401；带 0.4 启动 token 换取的会话 Cookie 访问 `/kimi/api/state` 返回 HTTP 200 和完整快照（隔离环境没有 Kimi 实例且 `autoStart=false`，`status='offline'` 是预期结果）。
- Web 启动图包含 `dsh-use-kimi/client.js`；通过其 combo URL 下载客户端脚本成功，`node --check` 通过；真实浏览器打开侧栏面板无白屏与未捕获异常。
- `npm pack --ignore-scripts --json` 成功，发布文件包含 Host、Client、patch、locale、图标和本审计文档，发布产物附 `SHA256SUMS.txt`。

未执行真实 Kimi 账号的模型调用、审批或额度操作。

## 历史：DSH 0.3.0-rc.4 审计（0.2.3）

- 0.3.0-rc.4 下 Host、Client、bundle、locale 与工具 API 均匹配；新增 `dsh.manifestVersion`、根图标、`exports['./cordis.patch.yml']`。
- `evaluatePluginCompatibility()` 以 0.3.0-rc.4 调用返回 `undefined`；隔离 profile 加载、认证后 `/kimi/api/state`、客户端 combo 下载均通过。
- `engines.dsh` 当时为 `>=0.2.2-rc.5 <0.4.0-0`，0.4.0-rc.2 预检放行但未声明审计；0.2.4 起放宽到 `<0.5.0-0`。
