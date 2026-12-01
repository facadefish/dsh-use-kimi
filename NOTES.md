# NOTES

状态：进行中
目标：把 Kimi 协同台发布到 npm 与 DSH 插件市场（awesome-dsh-plugin 目录），并完成文档与命名收尾
下次：等仓库创建满 1 天后提交 awesome-dsh-plugin 条目 PR；npm 发布需要用户先在本机 `npm login`
技能：无（本轮未改动项目内技能；协议参考 `~/.dsh/skills/use-kimi-code/scripts/kap.mjs`）
最后决定：产品名统一 `dsh-use-kimi`／英文 Kimi Workbench；设置目录迁到 `~/.dsh/dsh-use-kimi/`（旧 `~/.dsh/kimi-bridge/` 只读回退一次）；版本 0.2.1
更新日期：2026-12-01

## 本轮记录

- 仓库：https://github.com/facadefish/dsh-use-kimi（Public、MIT），提交 `54b2455`，标签 `v0.2.1`。
- 已完成：双语 README 的 npm 安装方式、命名统一（英文侧 Kimi Bridge → Kimi Workbench）、设置目录迁移与升级回退、`screenshots.json`、180/512 PNG 图标、Release 附带 `dsh-use-kimi-0.2.1.tgz`。
- 已验证：npm 打包产物解压后安装可用（`/kimi/api/state` online、v2.7.3）；旧设置文件回退读取、保存写新路径，均实测。
- 待办：npm 发布（缺登录态）、awesome-dsh-plugin PR（仓库年龄门槛 1 天）、GitHub 社交预览图需人工上传。

## 待回馈中央

- 无（本轮为发布动作，暂未沉淀跨项目事实）