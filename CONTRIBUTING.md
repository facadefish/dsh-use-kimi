# 贡献指南

感谢愿意一起改进 **Kimi 协同台**。这是一个小体量插件，保持简单、可验证比堆功能更重要。

## 提 Issue 前

1. 先看 [README](README.md) 的「已知限制」，确认不是已声明的边界。
2. 搜索现有 Issue，避免重复。
3. 附上环境：DSH 版本、Kimi Code 版本（`kimi --version`）、操作系统、Node 版本。
4. 附上现象与复现步骤；涉及界面请附截图（**打码昵称、额度等个人信息**）。
5. 贴日志前删掉 token、绝对路径中的用户名、session id 等敏感内容。

## 开发环境

```bash
git clone https://github.com/facadefish/dsh-use-kimi.git
cd dsh-use-kimi
node --check index.js
for f in lib/*.js; do node --check "$f"; done
node -e "new Function(require('fs').readFileSync('client.js','utf8'))"
```

没有构建步骤，也没有 npm 依赖。把目录装进本机 DSH 即可调试：

1. DSH 插件管理器 → `install_bundle` 指向本目录；
2. 改 Host（`index.js` / `lib/*`）：禁用再启用插件；
3. 改 Client（`client.js`）：DSH client HMR 自动刷新。

## 代码约定

- **零依赖**：Host 与 Client 都不引入第三方包；需要的能力自己写（参考 `lib/acp.js` 里的 JSON-RPC 与 `lib/usage.js`）。
- **颜色只用主题变量**：`--dsw-alias-*`，不要写死色值；`brand-primary` 当底色时文字用 `--dsw-alias-bg-base`（暗色主题下 `brand-primary` 接近白色）。
- **文案走 locale**：`client.js` 的 `ZH` / `EN` 两个词典同步加键，不要硬编码中文。
- **注册要可清理**：所有 `ctx.effect` / `ctx.on` 返回 disposer。
- **注释写「为什么」**：文件头写职责边界，关键函数写取舍理由。
- **不扩大范围**：v0.4 明确不做导出、分叉、归档、多实例、远程实例、桌面通知、浏览非本插件创建的 Kimi 会话；要加请先开 Issue 讨论。

## 提交 PR

1. 从 `main` 切分支：`feat/xxx`、`fix/xxx`、`docs/xxx`。
2. 一个 PR 只做一件事；附上「改了什么 / 为什么 / 怎么验证」。
3. 自测清单：
   - [ ] 语法检查通过 && `npm test` 28/28 通过（零依赖 fake ACP，不需要真实 Kimi）；
   - [ ] 在真实 DSH 0.4 + Kimi 环境打开右侧面板，首屏、交棒、审批、底部追问、停止至少各跑一次；
   - [ ] token 不出现在 `/kimi/api/state`、SSE、DOM、localStorage/sessionStorage；
   - [ ] 带外部 `Origin` 的请求仍返回 403；
   - [ ] 断连后 5 秒内显示「未连接」，恢复后自动重连；
   - [ ] `CHANGELOG.md` 已更新。
4. 提交信息用祈使句：`fix: 审批失败不再提示成功`。

## 许可证

提交的代码默认以 [MIT](LICENSE) 授权。
