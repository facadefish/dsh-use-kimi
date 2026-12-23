/**
 * client.js — Kimi 协同台 / Kimi Workbench (browser half)
 *
 * 职责边界（为什么这样切）：
 *   - 这个文件永远看不到 KAP token。它只调用同源 `/kimi/api/*`，token 只存在于 Host 进程。
 *   - Host 把 KAP 的原始事件帧转发过来，本文件负责归约成时间线。把 reducer 放在客户端，
 *     意味着 KAP 协议以后新增事件类型时，Host 进程不需要跟着升级。
 *   - 只挂两个 slot：`sidebar.panellist`（侧栏入口）和 `main`（同一个 id 作为 key 的中央面板）。
 *
 * 设计取舍（v0.2）：
 *   - 「操作可信度」优先于装饰：审批结果只信服务端回执；切会话时旧请求的响应会被丢弃；
 *     草稿按会话隔离，输入第一笔就把当前会话钉住，避免「跟随最新」把草稿带去别的会话。
 *   - 所有错误都出现在它该出现的位置（首屏、卡片、输入区、横幅），不再只靠 8 秒 toast。
 *
 * 没有 JSX、没有额外依赖：DSH 的模块加载器只给 `require`，约定返回 `{inject, apply}`。
 */
window.__ModuleLoader__.load({
  id: 'dsh-use-kimi',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const NS = 'dsh-use-kimi'

    // ---------------------------------------------------------------- dictionaries
    const ZH = {
      'entry.label': '协同台',
      'app.title': 'Kimi 协同台',
      'status.online': '在线',
      'status.connecting': '连接中',
      'status.offline': '未连接',
      'status.error': '异常',
      'status.idle': '待连接',
      'conn.live': '实时更新',
      'conn.polling': '轮询刷新',
      'conn.stale': '只读快照',
      'btn.refresh': '刷新',
      'btn.reconnect': '重新连接',
      'btn.settings': '设置',
      'btn.close': '关闭',
      'btn.save': '保存设置',
      'btn.send': '发送',
      'btn.steer': '纠偏',
      'btn.stop': '停止',
      'btn.approve': '批准执行',
      'btn.reject': '拒绝此操作',
      'btn.cancelWait': '取消等待',
      'btn.newSession': '新建会话',
      'btn.create': '创建会话',
      'btn.retry': '重试',
      'btn.copy': '复制',
      'btn.copied': '已复制',
      'btn.loadMore': '加载更多',
      'btn.loadEarlier': '加载更早的回合',
      'btn.backToLatest': '回到最新',
      'btn.reload': '重新加载',
      'usage.title': '额度',
      'usage.updated': '更新于',
      'usage.5h': '5 小时窗口',
      'usage.7d': '7 天窗口',
      'usage.used': '已用 {pct}',
      'usage.remaining': '剩余 {pct}',
      'usage.resets': '{rel}后重置',
      'usage.stale': '额度快照可能过期',
      'usage.unknown': '未取到额度窗口，按偏紧处理',
      'pressure.ample': '充足',
      'pressure.normal': '正常',
      'pressure.tight': '偏紧',
      'pressure.critical': '告急',
      'pressure.unknown': '未知',
      'sessions.title': '会话',
      'sessions.count': '已显示 {shown} / 共 {total}',
      'sessions.search': '搜索标题或目录',
      'sessions.empty': '还没有会话',
      'sessions.emptyHint': '新建一个会话，把任务交给 Kimi。',
      'sessions.noMatch': '没有匹配的会话',
      'sessions.loading': '正在读取会话…',
      'sessions.offline': '暂时无法获取会话',
      'sessions.follow': '跟随最新',
      'sessions.pinned': '已固定',
      'sessions.pin': '固定当前',
      'sessions.followHint': '新会话出现时自动切过去',
      'sessions.pinHint': '只看当前会话，不跟随更新',
      'pending.title': '待审批',
      'pending.count': '{n} 个会话在等你',
      'pending.one': '待审批',
      'session.none': '左侧选一个会话，或用「新建会话」开一个',
      'session.manual': '人工审批',
      'session.auto': '自动执行',
      'session.yolo': '全放行',
      'timeline.empty': '这个会话还没有回合',
      'timeline.emptyHint': '在下方发一句话，或在终端里继续这个会话。',
      'timeline.loading': '正在加载时间线…',
      'timeline.loadEarlier': '还有更早的回合',
      'role.you': '你',
      'role.kimi': 'Kimi',
      'role.fromDsh': 'DSH 派活',
      'reason.label': '思考过程',
      'stage.input': '准备输入',
      'stage.awaiting_approval': '等待审批',
      'stage.executing': '执行中',
      'stage.done': '完成',
      'stage.failed': '失败',
      'turn.label': '第 {n} 回合',
      'turn.running': '进行中',
      'turn.completed': '已完成',
      'turn.interrupted': '已停止',
      'turn.failed': '失败',
      'approval.title': '需要你审批',
      'approval.subtitle': 'Kimi 请求执行以下操作',
      'approval.expiresIn': '还剩 {time}',
      'approval.expired': '已过期，未执行',
      'approval.failed': '未处理：{msg}',
      'approval.refresh': '刷新审批状态',
      'approval.tool': '工具',
      'composer.placeholder': '给 Kimi 发消息…',
      'composer.hint': 'Enter 发送 · Shift+Enter 换行',
      'composer.target': '发送到：{title}',
      'composer.sending': '发送中…',
      'composer.unsent': '未发送：{msg}',
      'composer.retry': '重试发送',
      'composer.discard': '丢弃',
      'form.title': '设置',
      'form.conn': '连接',
      'form.defaults': '新会话默认值',
      'form.advanced': '高级',
      'form.autoStart': '未发现实例时自动拉起 Kimi 服务',
      'form.autoStartHint': '关闭后只能连接已经运行的 Kimi 服务。',
      'form.defaultModel': '默认模型',
      'form.defaultMode': '新建会话的审批模式',
      'form.defaultCwd': '默认工作目录',
      'form.pollMs': '会话列表刷新间隔',
      'form.pollMsHint': '毫秒，1000–60000。过大时其它窗口的新消息会晚一些出现。',
      'form.kimiBin': 'kimi 可执行文件路径',
      'form.kimiBinHint': '留空自动查找 ~/.kimi-code/bin/kimi。',
      'form.hint.cwd': '留空则用当前 DSH 会话目录',
      'form.connInfo': '当前连接',
      'form.connNone': '尚未连接',
      'form.createTitle': '新建 Kimi 会话',
      'form.titleLabel': '标题',
      'form.titlePlaceholder': '例如：修复登录接口',
      'form.cwdLabel': '工作目录',
      'form.modelLabel': '模型',
      'form.modeLabel': '审批模式',
      'form.modeHint': '只有「人工审批」会话才会把写文件/执行命令挂起等你点。',
      'error.title': '操作失败',
      'error.boot': '无法连接 Kimi 协同台',
      'error.bootHint': '插件路由可能还没就绪，或 DSH 正在重启。可以重新加载，或检查 Kimi 服务。',
      'error.concurrent': '账号并发已达上限，本条未发送；草稿已保留。请等一个任务结束后重试。',
      'empty.connecting': '正在连接 Kimi Code…',
      'empty.connectingHint': '首次连接可能需要几秒钟。',
      'empty.offline': '未连接到 Kimi Code',
      'empty.offlineHint': '确认已登录 `kimi`，或点「重新连接」。',
      'dot.turn': '回合进行中',
      'dot.idle': '空闲',
      'banner.offline': '连接已断开，正在自动重连',
      'banner.starting': '正在启动 Kimi 服务…',
      'banner.retrying': '正在重试（第 {n} 次）',
      'banner.stale': '只读快照 · 更新于 {time}',
      'banner.sse': '实时连接中断，已切换为每 2.5 秒刷新',
      'banner.sseRetry': '重试实时连接',
      'banner.sseRestored': '已恢复实时更新',
      'toast.approved': '已批准执行',
      'toast.rejected': '已拒绝此操作',
      'toast.cancelled': '已取消等待',
      'toast.sent': '已提交',
      'toast.saved': '设置已保存',
      'toast.created': '会话已创建',
      'time.now': '刚刚',
      'time.min': '{n} 分钟前',
      'time.hour': '{n} 小时前',
      'time.day': '{n} 天前',
      'time.second': '{n} 秒',
      'time.minute': '{n} 分钟',
      'time.hourShort': '{n} 小时',
      'time.dayShort': '{n} 天',
    }
    const EN = {
      'entry.label': 'Workbench',
      'app.title': 'Kimi Workbench',
      'status.online': 'online',
      'status.connecting': 'connecting',
      'status.offline': 'offline',
      'status.error': 'error',
      'status.idle': 'idle',
      'conn.live': 'live',
      'conn.polling': 'polling',
      'conn.stale': 'read-only snapshot',
      'btn.refresh': 'Refresh',
      'btn.reconnect': 'Reconnect',
      'btn.settings': 'Settings',
      'btn.close': 'Close',
      'btn.save': 'Save settings',
      'btn.send': 'Send',
      'btn.steer': 'Steer',
      'btn.stop': 'Stop',
      'btn.approve': 'Approve',
      'btn.reject': 'Reject',
      'btn.cancelWait': 'Dismiss',
      'btn.newSession': 'New session',
      'btn.create': 'Create session',
      'btn.retry': 'Retry',
      'btn.copy': 'Copy',
      'btn.copied': 'Copied',
      'btn.loadMore': 'Load more',
      'btn.loadEarlier': 'Load earlier turns',
      'btn.backToLatest': 'Back to latest',
      'btn.reload': 'Reload',
      'usage.title': 'Quota',
      'usage.updated': 'updated',
      'usage.5h': '5-hour window',
      'usage.7d': '7-day window',
      'usage.used': '{pct} used',
      'usage.remaining': '{pct} left',
      'usage.resets': 'resets in {rel}',
      'usage.stale': 'Quota snapshot may be stale',
      'usage.unknown': 'No quota window available; treating as tight',
      'pressure.ample': 'ample',
      'pressure.normal': 'normal',
      'pressure.tight': 'tight',
      'pressure.critical': 'critical',
      'pressure.unknown': 'unknown',
      'sessions.title': 'Sessions',
      'sessions.count': 'showing {shown} of {total}',
      'sessions.search': 'Search title or folder',
      'sessions.empty': 'No sessions yet',
      'sessions.emptyHint': 'Create one and hand a task to Kimi.',
      'sessions.noMatch': 'No matching sessions',
      'sessions.loading': 'Loading sessions…',
      'sessions.offline': 'Sessions unavailable',
      'sessions.follow': 'Following latest',
      'sessions.pinned': 'Pinned',
      'sessions.pin': 'Pin current',
      'sessions.followHint': 'Switch to new sessions automatically',
      'sessions.pinHint': 'Stay on the current session',
      'pending.title': 'Needs approval',
      'pending.count': '{n} sessions waiting',
      'pending.one': 'approval',
      'session.none': 'Pick a session on the left, or create one.',
      'session.manual': 'manual approval',
      'session.auto': 'auto',
      'session.yolo': 'yolo',
      'timeline.empty': 'No turns yet',
      'timeline.emptyHint': 'Send something below, or continue this session in a terminal.',
      'timeline.loading': 'Loading timeline…',
      'timeline.loadEarlier': 'Earlier turns available',
      'role.you': 'You',
      'role.kimi': 'Kimi',
      'role.fromDsh': 'from DSH',
      'reason.label': 'Reasoning',
      'stage.input': 'input',
      'stage.awaiting_approval': 'awaiting approval',
      'stage.executing': 'executing',
      'stage.done': 'done',
      'stage.failed': 'failed',
      'turn.label': 'Turn {n}',
      'turn.running': 'running',
      'turn.completed': 'completed',
      'turn.interrupted': 'interrupted',
      'turn.failed': 'failed',
      'approval.title': 'Approval required',
      'approval.subtitle': 'Kimi wants to run the following action',
      'approval.expiresIn': '{time} left',
      'approval.expired': 'Expired, not executed',
      'approval.failed': 'Not handled: {msg}',
      'approval.refresh': 'Refresh approvals',
      'approval.tool': 'tool',
      'composer.placeholder': 'Message Kimi…',
      'composer.hint': 'Enter to send · Shift+Enter for a new line',
      'composer.target': 'Sending to: {title}',
      'composer.sending': 'Sending…',
      'composer.unsent': 'Not sent: {msg}',
      'composer.retry': 'Retry send',
      'composer.discard': 'Discard',
      'form.title': 'Settings',
      'form.conn': 'Connection',
      'form.defaults': 'Defaults for new sessions',
      'form.advanced': 'Advanced',
      'form.autoStart': 'Start the Kimi service when no instance answers',
      'form.autoStartHint': 'When off, this plugin only connects to an already-running service.',
      'form.defaultModel': 'Default model',
      'form.defaultMode': 'Approval mode for new sessions',
      'form.defaultCwd': 'Default working directory',
      'form.pollMs': 'Session list refresh interval',
      'form.pollMsHint': 'Milliseconds, 1000–60000. Larger values make new messages from other windows appear later.',
      'form.kimiBin': 'kimi executable path',
      'form.kimiBinHint': 'Empty = auto-detect ~/.kimi-code/bin/kimi.',
      'form.hint.cwd': 'Empty means the current DSH session directory',
      'form.connInfo': 'Current connection',
      'form.connNone': 'Not connected',
      'form.createTitle': 'New Kimi session',
      'form.titleLabel': 'Title',
      'form.titlePlaceholder': 'e.g. Fix the login endpoint',
      'form.cwdLabel': 'Working directory',
      'form.modelLabel': 'Model',
      'form.modeLabel': 'Approval mode',
      'form.modeHint': 'Only "manual" sessions suspend tool calls for a human.',
      'error.title': 'Request failed',
      'error.boot': 'Cannot reach Kimi Workbench',
      'error.bootHint': 'The plugin route may not be ready yet, or DSH is restarting. Reload, or check the Kimi service.',
      'error.concurrent': 'Concurrent request limit reached; this message was not sent and your draft was kept. Retry after another task finishes.',
      'empty.connecting': 'Connecting to Kimi Code…',
      'empty.connectingHint': 'The first connection can take a few seconds.',
      'empty.offline': 'Not connected to Kimi Code',
      'empty.offlineHint': 'Make sure `kimi` is logged in, or press Reconnect.',
      'dot.turn': 'turn running',
      'dot.idle': 'idle',
      'banner.offline': 'Connection lost — reconnecting automatically',
      'banner.starting': 'Starting the Kimi service…',
      'banner.retrying': 'Retrying (#{n})',
      'banner.stale': 'Read-only snapshot · updated {time}',
      'banner.sse': 'Live stream interrupted — falling back to a 2.5 s refresh',
      'banner.sseRetry': 'Retry live stream',
      'banner.sseRestored': 'Live stream restored',
      'toast.approved': 'Approved',
      'toast.rejected': 'Rejected',
      'toast.cancelled': 'Dismissed',
      'toast.sent': 'Sent',
      'toast.saved': 'Settings saved',
      'toast.created': 'Session created',
      'time.now': 'just now',
      'time.min': '{n}m ago',
      'time.hour': '{n}h ago',
      'time.day': '{n}d ago',
      'time.second': '{n}s',
      'time.minute': '{n}m',
      'time.hourShort': '{n}h',
      'time.dayShort': '{n}d',
    }

    // ---------------------------------------------------------------- styles
    // 只用 --dsw-alias-*：这是宿主主题唯一承诺的稳定接口，写死颜色会在暗色/亮色切换时破相。
    const CSS = `
.kb-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.55;-webkit-font-smoothing:antialiased}
.kb-root *{box-sizing:border-box}
.kb-head{display:flex;align-items:center;gap:9px;padding:0 14px;height:48px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);flex:none}
.kb-brand{display:flex;align-items:center;gap:8px;min-width:0}
.kb-title{font-weight:650;font-size:14px;letter-spacing:.01em;white-space:nowrap}
.kb-sub{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.kb-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none;box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-idle-primary) 18%, transparent)}
.kb-dot[data-s="online"]{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent)}
.kb-dot[data-s="connecting"]{background:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, transparent);animation:kb-pulse 1.4s ease-in-out infinite}
.kb-dot[data-s="offline"],.kb-dot[data-s="error"]{background:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent)}
.kb-spacer{flex:1}
.kb-muted{color:var(--dsw-alias-label-secondary)}
.kb-hint{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.55}
.kb-err{color:var(--dsw-alias-state-error-primary)}
.kb-ico{display:inline-flex;align-items:center;justify-content:center;flex:none}
.kb-ibtn{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;cursor:pointer;padding:0;font-family:inherit}
.kb-ibtn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.kb-ibtn:focus-visible,.kb-btn:focus-visible,.kb-row:focus-visible,.kb-ta:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.kb-ibtn:disabled{opacity:.4;cursor:not-allowed}
.kb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 10px;font-size:12px;line-height:18px;cursor:pointer;font-family:inherit;font-weight:500;transition:background .12s ease,border-color .12s ease}
.kb-btn:hover:not(:disabled){background:var(--dsw-alias-bg-overlay)}
.kb-btn:disabled{opacity:.42;cursor:not-allowed}
.kb-btn.primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-bg-base);font-weight:600}
.kb-btn.primary:hover:not(:disabled){filter:brightness(1.06)}
.kb-btn.danger{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, transparent);background:transparent}
.kb-btn.danger:hover:not(:disabled){background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)}
.kb-btn.ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary)}
.kb-btn.ghost:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.kb-btn.small{padding:2px 8px;font-size:11.5px;line-height:16px}
.kb-body{display:flex;flex:1;min-height:0}
.kb-left{width:288px;flex:none;border-right:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;min-height:0;background:var(--dsw-alias-bg-layer-1)}
.kb-right{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;position:relative;background:var(--dsw-alias-bg-base)}
.kb-card{margin:10px 10px 6px;padding:11px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-base);flex:none}
.kb-card-h{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);margin-bottom:8px;text-transform:uppercase;letter-spacing:.06em}
.kb-usage-user{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin:-3px 0 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-usage-row{margin-top:9px}
.kb-usage-top{display:flex;align-items:baseline;gap:6px;justify-content:space-between}
.kb-usage-name{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.kb-usage-pct{font-size:12.5px;font-weight:650;font-variant-numeric:tabular-nums}
.kb-usage-sub{display:flex;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-top:2px;font-variant-numeric:tabular-nums}
.kb-bar{height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin:5px 0 3px}
.kb-bar>i{display:block;height:100%;border-radius:2px;background:var(--dsw-alias-brand-primary);transition:width .35s ease}
.kb-bar[data-p="tight"]>i{background:var(--dsw-alias-state-warn-primary)}
.kb-bar[data-p="critical"]>i{background:var(--dsw-alias-state-error-primary)}
.kb-usage-foot{display:flex;align-items:center;gap:5px;margin-top:8px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.kb-list-h{display:flex;align-items:center;gap:6px;padding:8px 10px 6px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.06em;border-top:1px solid var(--dsw-alias-border-l1);flex:none}
.kb-count{font-weight:500;letter-spacing:0;text-transform:none;font-size:10.5px}
.kb-search{display:flex;align-items:center;gap:6px;margin:0 10px 6px;padding:0 8px;height:30px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-base);flex:none}
.kb-search input{flex:1;min-width:0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;outline:none}
.kb-search input::placeholder{color:var(--dsw-alias-label-secondary)}
.kb-follow{display:flex;align-items:center;gap:6px;margin:0 10px 6px;padding:5px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-base);font-size:11px;color:var(--dsw-alias-label-secondary);flex:none}
.kb-switch{position:relative;width:26px;height:15px;border-radius:99px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;padding:0;flex:none;transition:background .15s ease,border-color .15s ease}
.kb-switch::after{content:'';position:absolute;top:1px;left:1px;width:11px;height:11px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:transform .15s ease,background .15s ease}
.kb-switch[data-on="1"]{background:var(--dsw-alias-brand-primary);border-color:transparent}
.kb-switch[data-on="1"]::after{transform:translateX(11px);background:var(--dsw-alias-bg-base)}
.kb-list{flex:1;overflow:auto;min-height:0;padding:0 6px 10px}
.kb-row{display:block;width:100%;text-align:left;border:0;background:transparent;color:inherit;padding:8px 9px;cursor:pointer;font-family:inherit;border-radius:8px;position:relative}
.kb-row:hover{background:var(--dsw-alias-bg-layer-2)}
.kb-row[data-active="1"]{background:var(--dsw-alias-bg-layer-2)}
.kb-row[data-active="1"]::before{content:'';position:absolute;left:0;top:8px;bottom:8px;width:2px;border-radius:2px;background:var(--dsw-alias-brand-primary)}
.kb-row-t{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:500;min-width:0}
.kb-row-n{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-row-s{margin-top:2px;font-size:10.5px;color:var(--dsw-alias-label-secondary);display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.kb-row-s .kb-sep{opacity:.45}
.kb-badge{font-size:10px;padding:0 5px;border-radius:999px;border:1px solid currentColor;line-height:15px;white-space:nowrap;flex:none}
.kb-badge.warn{color:var(--dsw-alias-state-warn-primary)}
.kb-badge.err{color:var(--dsw-alias-state-error-primary)}
.kb-badge.ok{color:var(--dsw-alias-state-success-primary)}
.kb-badge.muted{color:var(--dsw-alias-label-secondary)}
.kb-badge.solid{background:var(--dsw-alias-bg-layer-2);border-color:transparent;color:var(--dsw-alias-label-secondary)}
.kb-pending{margin:0 10px 6px;border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent);border-radius:9px;background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, var(--dsw-alias-bg-base));padding:8px 9px;flex:none}
.kb-pending-h{display:flex;align-items:center;gap:5px;font-size:11px;font-weight:650;color:var(--dsw-alias-state-warn-primary);margin-bottom:4px}
.kb-pending-row{display:block;width:100%;text-align:left;border:0;background:transparent;color:inherit;font:inherit;font-size:11.5px;padding:3px 0;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-pending-row:hover{color:var(--dsw-alias-brand-primary)}
.kb-main{flex:1;display:flex;flex-direction:column;min-height:0}
.kb-shead{display:flex;align-items:center;gap:8px;padding:9px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;min-height:44px;background:var(--dsw-alias-bg-base)}
.kb-shead-t{font-weight:650;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:42%}
.kb-shead-meta{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden}
.kb-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:10.5px;white-space:nowrap;max-width:190px;overflow:hidden;text-overflow:ellipsis}
.kb-chip[data-k="manual"]{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent)}
.kb-chip[data-k="yolo"]{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent)}
.kb-scroll{flex:1;overflow:auto;min-height:0;padding:14px 0 8px;scroll-behavior:auto}
.kb-thread{max-width:840px;margin:0 auto;padding:0 20px}
.kb-turn{padding:2px 0 8px}
.kb-turn + .kb-turn{border-top:1px solid var(--dsw-alias-border-l1);margin-top:8px;padding-top:12px}
.kb-turn-h{display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--dsw-alias-label-secondary);margin-bottom:8px;font-variant-numeric:tabular-nums}
.kb-turn-no{font-weight:600;letter-spacing:.02em}
.kb-item{margin:8px 0}
.kb-msg{white-space:pre-wrap;word-break:break-word;line-height:1.65;font-size:13px}
.kb-msg.assistant{display:flex;gap:9px;align-items:flex-start}
.kb-avatar{width:22px;height:22px;border-radius:7px;background:var(--dsw-alias-bg-layer-2);display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);flex:none;margin-top:1px}
.kb-msg-body{min-width:0;flex:1}
.kb-msg.user{display:flex;justify-content:flex-end}
.kb-bubble{max-width:78%;padding:8px 12px;border-radius:12px 12px 4px 12px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);white-space:pre-wrap;word-break:break-word;line-height:1.65}
.kb-who{font-size:10px;color:var(--dsw-alias-label-secondary);margin-bottom:3px;display:flex;align-items:center;gap:5px}
.kb-reason{font-size:12px;color:var(--dsw-alias-label-secondary);border-left:2px solid var(--dsw-alias-border-l2);padding:1px 0 1px 9px;margin:6px 0;white-space:pre-wrap;line-height:1.55}
.kb-reason>summary{cursor:pointer;font-size:11px;list-style:none;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:5px}
.kb-reason>summary::-webkit-details-marker{display:none}
.kb-reason>summary::before{content:'▸';font-size:9px;transition:transform .12s ease}
.kb-reason[open]>summary::before{transform:rotate(90deg)}
.kb-tool{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.kb-tool-h{display:flex;align-items:center;gap:7px;padding:7px 10px;font-size:12px;cursor:pointer;user-select:none}
.kb-tool-h:hover{background:var(--dsw-alias-bg-layer-2)}
.kb-tool-name{font-weight:650}
.kb-tool-sum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.kb-tool-b{padding:0 10px 9px}
.kb-tool-actions{display:flex;gap:6px;margin-bottom:5px}
.kb-pre{margin:0;padding:7px 9px;border-radius:6px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;line-height:1.5}
.kb-tool-b.open .kb-pre{max-height:none}
.kb-pre.err{border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);color:var(--dsw-alias-state-error-primary)}
.kb-notice{margin:8px 0;padding:7px 10px;border-radius:7px;font-size:11.5px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.kb-notice[data-l="warn"]{border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent);color:var(--dsw-alias-state-warn-primary)}
.kb-notice[data-l="error"]{border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);color:var(--dsw-alias-state-error-primary)}
.kb-approve-wrap{flex:none;padding:6px 16px 0;background:var(--dsw-alias-bg-base);max-width:880px;margin:0 auto;width:100%}
.kb-approve{border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, transparent);border-left:3px solid var(--dsw-alias-state-warn-primary);border-radius:9px;background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, var(--dsw-alias-bg-base));padding:10px 12px}
.kb-approve-h{display:flex;align-items:center;gap:7px;font-weight:650;color:var(--dsw-alias-state-warn-primary);font-size:12.5px}
.kb-approve-sub{font-size:11.5px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.kb-approve-b{margin-top:7px;font-size:11.5px;white-space:pre-wrap;word-break:break-word;max-height:180px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;line-height:1.5;color:var(--dsw-alias-label-primary)}
.kb-approve-foot{display:flex;align-items:center;gap:7px;margin-top:9px;flex-wrap:wrap}
.kb-compose{flex:none;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);padding:9px 16px 10px}
.kb-compose-in{max-width:840px;margin:0 auto}
.kb-ta{width:100%;resize:none;min-height:56px;max-height:200px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:9px 11px;font:inherit;font-size:13px;line-height:1.55;outline:none;display:block}
.kb-ta::placeholder{color:var(--dsw-alias-label-secondary)}
.kb-ta:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)}
.kb-ta:disabled{opacity:.6}
.kb-actions{display:flex;gap:6px;margin-top:7px;align-items:center;flex-wrap:wrap}
.kb-sendnote{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.kb-unsent{margin-top:7px;border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent);border-radius:7px;padding:6px 9px;font-size:11.5px;color:var(--dsw-alias-state-warn-primary);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.kb-empty{display:flex;flex:1;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);flex-direction:column;gap:8px;padding:28px;text-align:center;line-height:1.6}
.kb-empty-ico{width:44px;height:44px;border-radius:14px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);margin-bottom:2px}
.kb-empty-t{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.kb-empty-d{font-size:11.5px;max-width:320px}
.kb-skel{padding:16px;display:flex;flex-direction:column;gap:10px;flex:1}
.kb-skel i{display:block;height:12px;border-radius:6px;background:linear-gradient(90deg,var(--dsw-alias-bg-layer-2) 25%,var(--dsw-alias-bg-overlay) 37%,var(--dsw-alias-bg-layer-2) 63%);background-size:400% 100%;animation:kb-shimmer 1.4s ease infinite}
.kb-skel i:nth-child(1){width:38%;height:18px}
.kb-skel i:nth-child(2){width:88%}
.kb-skel i:nth-child(3){width:72%}
.kb-skel i:nth-child(4){width:80%;height:56px}
.kb-banner{display:flex;align-items:center;gap:8px;padding:7px 14px;font-size:11.5px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);flex:none}
.kb-banner[data-k="warn"]{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-layer-1))}
.kb-banner[data-k="err"]{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1))}
.kb-toasts{position:absolute;right:16px;bottom:110px;display:flex;flex-direction:column;gap:8px;z-index:40;max-width:360px;pointer-events:none}
.kb-toast{padding:8px 12px;border-radius:9px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);box-shadow:0 8px 24px rgba(0,0,0,.24);font-size:12px;white-space:pre-wrap;animation:kb-in .16s ease}
.kb-toast[data-l="error"]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.kb-toast[data-l="ok"]{border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent)}
.kb-fab{position:absolute;left:50%;transform:translateX(-50%);bottom:118px;z-index:15;display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);font-size:11.5px;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.22);font-family:inherit}
.kb-fab:hover{background:var(--dsw-alias-bg-layer-2)}
.kb-overlay{position:absolute;inset:0;background:color-mix(in srgb, var(--dsw-alias-bg-base) 72%, transparent);z-index:50;display:flex;align-items:flex-start;justify-content:center;padding:28px 16px;overflow:auto}
.kb-sheet{width:100%;max-width:560px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.3);display:flex;flex-direction:column;max-height:calc(100% - 24px);animation:kb-in .16s ease}
.kb-sheet-h{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-sheet-t{font-size:14px;font-weight:650}
.kb-form{padding:6px 16px 16px;display:flex;flex-direction:column;gap:14px;overflow:auto}
.kb-group{display:flex;flex-direction:column;gap:10px}
.kb-group-h{font-size:10.5px;font-weight:650;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.07em;margin-top:8px;padding-bottom:2px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-field{display:flex;flex-direction:column;gap:4px}
.kb-field>label{font-size:11.5px;color:var(--dsw-alias-label-primary);font-weight:500}
.kb-input,.kb-select{box-sizing:border-box;width:100%;height:32px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none}
.kb-input:focus,.kb-select:focus{border-color:var(--dsw-alias-brand-primary)}
.kb-check{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.45}
.kb-check input{margin:2px 0 0}
.kb-conn{display:grid;grid-template-columns:auto 1fr;gap:5px 12px;font-size:11.5px;padding:9px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.kb-conn b{font-weight:500;color:var(--dsw-alias-label-secondary)}
.kb-conn span{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all}
@keyframes kb-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes kb-shimmer{0%{background-position:100% 50%}100%{background-position:0 50%}}
@keyframes kb-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (max-width:880px){.kb-left{width:240px}.kb-shead-meta .kb-chip.model{display:none}}
@media (prefers-reduced-motion:reduce){.kb-root *{animation:none!important;transition:none!important}}
`

    // ---------------------------------------------------------------- http helpers
    async function api(path, options) {
      const opts = Object.assign({ headers: {} }, options || {})
      if (opts.body !== undefined) {
        opts.headers = Object.assign({ 'content-type': 'application/json' }, opts.headers)
        opts.body = JSON.stringify(opts.body)
      }
      const res = await fetch(`/kimi/api${path}`, opts)
      let data = null
      try {
        data = await res.json()
      } catch {
        data = null
      }
      if (!res.ok) {
        const message = data && data.error ? data.error : `HTTP ${res.status}`
        const err = new Error(message)
        err.code = data ? data.code : 0
        err.status = res.status
        throw err
      }
      return data
    }

    // ---------------------------------------------------------------- timeline reducer
    function emptyTimeline() {
      return {
        session: null,
        agent: null,
        context: null,
        turns: [],
        pending: [],
        notices: [],
        loaded: false,
        loading: false,
        hasMore: false,
        minOrdinal: null,
      }
    }

    function normTurns(list) {
      const turns = Array.isArray(list) ? list.slice() : []
      for (const turn of turns) {
        turn.items = Array.isArray(turn.items) ? turn.items.map((item) => Object.assign({}, item)) : []
      }
      turns.sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0))
      return turns
    }

    function ensureTurn(turns, turnId) {
      const idx = turns.findIndex((t) => t.turn_id === turnId)
      if (idx >= 0) return { turns, idx }
      const stub = { turn_id: turnId, ordinal: Number.MAX_SAFE_INTEGER, items: [], status: 'running' }
      const next = turns.concat([stub])
      next.sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0))
      return { turns: next, idx: next.findIndex((t) => t.turn_id === turnId) }
    }

    function upsertTurn(turns, turn) {
      const base = ensureTurn(turns, turn.turn_id)
      const next = base.turns.slice()
      const prev = next[base.idx]
      const items = Array.isArray(turn.items) ? turn.items.map((item) => Object.assign({}, item)) : prev.items
      next[base.idx] = Object.assign({}, prev, turn, { items })
      return next
    }

    function upsertItem(turns, turnId, item) {
      const base = ensureTurn(turns, turnId)
      const next = base.turns.slice()
      const turn = Object.assign({}, next[base.idx])
      const items = (turn.items || []).slice()
      const at = items.findIndex((i) => i.item_id === item.item_id)
      if (at >= 0) items[at] = Object.assign({}, items[at], item)
      else items.push(Object.assign({}, item))
      turn.items = items
      next[base.idx] = turn
      return next
    }

    function patchItem(turns, turnId, itemId, set) {
      const base = ensureTurn(turns, turnId)
      const next = base.turns.slice()
      const turn = Object.assign({}, next[base.idx])
      const items = (turn.items || []).slice()
      const at = items.findIndex((i) => i.item_id === itemId)
      if (at < 0) return next
      items[at] = Object.assign({}, items[at], set)
      turn.items = items
      next[base.idx] = turn
      return next
    }

    function deltaItem(turns, turnId, itemId, field, delta) {
      const base = ensureTurn(turns, turnId)
      const next = base.turns.slice()
      const turn = Object.assign({}, next[base.idx])
      const items = (turn.items || []).slice()
      const at = items.findIndex((i) => i.item_id === itemId)
      if (at < 0) return next
      const item = Object.assign({}, items[at])
      const key = field || 'text'
      item[key] = String(item[key] || '') + String(delta || '')
      items[at] = item
      turn.items = items
      next[base.idx] = turn
      return next
    }

    function normPending(item) {
      return {
        interactionId: item.interactionId || item.interaction_id || '',
        kind: item.kind || 'approval',
        request: item.request || {},
      }
    }

    function mergePending(list, frame) {
      const entry = normPending({
        interaction_id: frame.interaction_id,
        kind: frame.kind,
        request: frame.request,
      })
      if (!entry.interactionId) return list
      const rest = list.filter((p) => p.interactionId !== entry.interactionId)
      if (frame.status === 'ended') return rest
      return rest.concat([entry])
    }

    function reduceFrame(timeline, payload) {
      const frame = payload && payload.frame
      if (!frame) return timeline
      const sid = payload.sessionId
      if (timeline.session && sid && timeline.session.id !== sid) return timeline
      const type = String(frame.type || '')
      const next = Object.assign({}, timeline)

      if (type === 'turns') {
        next.turns = normTurns(frame.turns)
        return next
      }
      if (type === 'agent' && frame.agent) {
        next.agent = frame.agent
        return next
      }
      if (type === 'context') {
        next.context = { contextTokens: frame.context_tokens, maxContextTokens: frame.max_context_tokens }
        return next
      }
      if (type === 'session_event') {
        const p = frame.payload || frame
        if (p.session && (!timeline.session || p.session.id === timeline.session.id)) {
          next.session = Object.assign({}, timeline.session, p.session)
        }
        return next
      }
      if ((type === 'turn' || type === 'turn.started' || type === 'turn.ended') && frame.turn) {
        next.turns = upsertTurn(next.turns, frame.turn)
        if (type === 'turn.started' && next.session) {
          next.session = Object.assign({}, next.session, { activity: 'turn', pending_interaction: 'none' })
        }
        if (type === 'turn.ended' && next.session) {
          const outcome = (frame.turn && frame.turn.outcome) || 'completed'
          next.session = Object.assign({}, next.session, { activity: 'idle', last_turn_outcome: outcome })
        }
        return next
      }
      if (type === 'turn_updated' && frame.turn_id) {
        const base = ensureTurn(next.turns, frame.turn_id)
        const turns = base.turns.slice()
        const turn = Object.assign({}, turns[base.idx])
        if (frame.step) turn.steps = (turn.steps || []).concat([frame.step])
        turns[base.idx] = turn
        next.turns = turns
        return next
      }
      if ((type === 'item' || type === 'item.started' || type === 'item.ended') && frame.item) {
        next.turns = upsertItem(next.turns, frame.turn_id, frame.item)
        return next
      }
      if (type === 'item_updated' && frame.item_id) {
        next.turns = patchItem(next.turns, frame.turn_id, frame.item_id, frame.set || {})
        return next
      }
      if (type === 'item_delta' && frame.item_id) {
        next.turns = deltaItem(next.turns, frame.turn_id, frame.item_id, frame.field, frame.delta)
        return next
      }
      if (type === 'interaction') {
        next.pending = mergePending(timeline.pending, frame)
        return next
      }
      if (type === 'notice') {
        next.notices = timeline.notices
          .concat([{ id: `${Date.now()}-${Math.random()}`, level: frame.level || 'info', title: frame.title || '', detail: frame.detail || '' }])
          .slice(-8)
        return next
      }
      return timeline
    }

    // ---------------------------------------------------------------- formatting
    function pad2(n) {
      return String(n).padStart(2, '0')
    }

    function fmtClock(iso) {
      const t = Date.parse(iso || '')
      if (!t) return ''
      const d = new Date(t)
      return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    }

    function fmtTime(ms) {
      const t = typeof ms === 'number' ? ms : Date.parse(ms || '')
      if (!t) return ''
      const d = new Date(t)
      return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
    }

    function relTime(iso, t) {
      const ms = Date.parse(iso || '')
      if (!ms) return ''
      const diff = Date.now() - ms
      if (diff < 0) {
        const remaining = -diff
        if (remaining < 60000) return t('time.second').replace('{n}', String(Math.ceil(remaining / 1000)))
        if (remaining < 3600000) return t('time.minute').replace('{n}', String(Math.ceil(remaining / 60000)))
        if (remaining < 86400000) return t('time.hourShort').replace('{n}', String(Math.ceil(remaining / 3600000)))
        return t('time.dayShort').replace('{n}', String(Math.ceil(remaining / 86400000)))
      }
      if (diff < 60000) return t('time.now')
      if (diff < 3600000) return t('time.min').replace('{n}', String(Math.floor(diff / 60000)))
      if (diff < 86400000) return t('time.hour').replace('{n}', String(Math.floor(diff / 3600000)))
      return t('time.day').replace('{n}', String(Math.floor(diff / 86400000)))
    }

    function fmtCountdown(ms, t) {
      if (ms <= 0) return '0s'
      const sec = Math.ceil(ms / 1000)
      if (sec < 60) return t('time.second').replace('{n}', String(sec))
      if (sec < 3600) return t('time.second').replace('{n}', String(sec % 60)) + ' ' + t('time.minute').replace('{n}', String(Math.floor(sec / 60)))
      return t('time.hourShort').replace('{n}', String(Math.floor(sec / 3600)))
    }

    function fmtDuration(ms, t) {
      if (!ms || ms < 1000) return ''
      const sec = Math.round(ms / 1000)
      if (sec < 60) return t('time.second').replace('{n}', String(sec))
      if (sec < 3600) return t('time.minute').replace('{n}', String(Math.floor(sec / 60)))
      return t('time.hourShort').replace('{n}', String(Math.floor(sec / 3600)))
    }

    function fmtPct(ratio) {
      if (typeof ratio !== 'number' || Number.isNaN(ratio)) return '?'
      return `${Math.round(ratio * 100)}%`
    }

    function stringify(value) {
      if (value === undefined || value === null) return ''
      if (typeof value === 'string') return value
      try {
        return JSON.stringify(value, null, 2)
      } catch {
        return String(value)
      }
    }

    function shortJson(value, max) {
      const s = stringify(value)
      if (!s) return ''
      const limit = max || 700
      return s.length > limit ? `${s.slice(0, limit)}\n…` : s
    }

    function describeToolInput(display) {
      if (display === undefined || display === null) return ''
      if (typeof display === 'string') return display
      if (typeof display !== 'object') return String(display)
      if (display.kind === 'command') return display.command || display.text || stringify(display)
      if (display.kind === 'file_io') {
        const parts = []
        if (display.path) parts.push(String(display.path))
        if (display.file_path) parts.push(String(display.file_path))
        if (display.summary) parts.push(String(display.summary))
        if (display.text) parts.push(String(display.text))
        if (!parts.length) return stringify(display)
        return parts.join('\n')
      }
      return stringify(display)
    }

    function toolSummary(item) {
      const display = item.display || item.input
      const text = describeToolInput(display) || stringify(item.input_text || item.input)
      const first = String(text || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)[0]
      return first ? first.slice(0, 120) : ''
    }

    function activityKind(session) {
      if (!session) return null
      if (session.pending_interaction === 'approval') return 'approval'
      if (session.pending_interaction === 'question') return 'question'
      if (session.activity === 'turn') return 'turn'
      return null
    }

    function turnStatus(turn, t) {
      if (turn.status === 'running') return { key: 'turn.running', cls: 'warn' }
      const outcome = turn.outcome || 'completed'
      if (outcome === 'completed') return { key: 'turn.completed', cls: 'ok' }
      if (outcome === 'interrupted') return { key: 'turn.interrupted', cls: 'muted' }
      return { key: 'turn.failed', cls: 'err' }
    }

    // ---------------------------------------------------------------- icons
    const ICON_PATHS = {
      refresh: ['M20 11a8 8 0 1 0-2.6 5.9', 'M20 5v6h-6'],
      plug: ['M9 3v6', 'M15 3v6', 'M6 9h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6z', 'M12 18v3'],
      settings: ['M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'],
      plus: ['M12 5v14', 'M5 12h14'],
      search: ['M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15z', 'M21 21l-4.8-4.8'],
      chevron: ['M9 6l6 6-6 6'],
      copy: ['M9 9h11v11H9z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
      check: ['M20 6L9 17l-5-5'],
      x: ['M18 6L6 18', 'M6 6l12 12'],
      stop: ['M7 7h10v10H7z'],
      send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
      alert: ['M12 9v4', 'M12 17h.01', 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z'],
      clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
      folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
      arrowDown: ['M12 5v14', 'M6 13l6 6 6-6'],
      spark: ['M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z'],
      shield: ['M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6z'],
    }

    function Icon(props) {
      const { name, size = 16, className } = props || {}
      const paths = ICON_PATHS[name] || ICON_PATHS.spark
      return h(
        'svg',
        {
          className: className || 'kb-ico',
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        paths.map((d, i) => h('path', { key: i, d })),
      )
    }

    function KimiIcon(props) {
      const size = props && props.size ? props.size : 20
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': 'true',
          style: { display: 'block' },
        },
        h('rect', {
          x: 2.4,
          y: 2.4,
          width: 19.2,
          height: 19.2,
          rx: 5.6,
          stroke: 'currentColor',
          strokeWidth: 1.4,
          opacity: 0.5,
        }),
        h('path', { d: 'M8.2 6.6v10.8', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }),
        h('path', {
          d: 'M15.7 6.7 9.6 12l6.1 5.3',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    // ---------------------------------------------------------------- small views
    function PressureCard(props) {
      const { snap, t, onRefresh, busy } = props
      const usage = snap && snap.usage ? snap.usage : null
      const usages = usage && usage.quota ? usage.quota.usages : null
      const rows = []
      if (usages) {
        for (const key of ['limit5h', 'limit7d']) {
          const w = usages[key]
          if (!w || typeof w.usedRatio !== 'number') continue
          rows.push({ key, usedRatio: w.usedRatio, resetAt: w.resetAt })
        }
      }
      let level = 'unknown'
      if (rows.length) {
        const remaining = Math.min(...rows.map((r) => 1 - r.usedRatio))
        if (remaining >= 0.65) level = 'ample'
        else if (remaining >= 0.35) level = 'normal'
        else if (remaining >= 0.15) level = 'tight'
        else level = 'critical'
      }
      const user = snap ? snap.user : null
      const stale = snap && snap.usageAt ? Date.now() - snap.usageAt > 180000 : false
      return h(
        'div',
        { className: 'kb-card' },
        h(
          'div',
          { className: 'kb-card-h' },
          h(Icon, { name: 'spark', size: 13 }),
          h('span', null, t('usage.title')),
          h('span', { className: 'kb-spacer' }),
          h('span', { className: `kb-badge ${level === 'critical' ? 'err' : level === 'tight' ? 'warn' : level === 'unknown' ? 'muted' : 'ok'}` }, t(`pressure.${level}`)),
          h(
            'button',
            { type: 'button', className: 'kb-ibtn', style: { width: 22, height: 22 }, title: t('btn.refresh'), 'aria-label': t('btn.refresh'), disabled: Boolean(busy), onClick: onRefresh },
            h(Icon, { name: 'refresh', size: 12 }),
          ),
        ),
        user ? h('div', { className: 'kb-usage-user' }, `${user.nickname || ''}${user.userLevelName ? ` · ${user.userLevelName}` : ''}`) : null,
        rows.length
          ? rows.map((row) =>
              h(
                'div',
                { key: row.key, className: 'kb-usage-row' },
                h(
                  'div',
                  { className: 'kb-usage-top' },
                  h('span', { className: 'kb-usage-name' }, t(row.key === 'limit5h' ? 'usage.5h' : 'usage.7d')),
                  h('span', { className: 'kb-usage-pct' }, t('usage.used').replace('{pct}', fmtPct(row.usedRatio))),
                ),
                h('div', { className: 'kb-bar', 'data-p': level }, h('i', { style: { width: `${Math.min(100, Math.round(row.usedRatio * 100))}%` } })),
                h(
                  'div',
                  { className: 'kb-usage-sub' },
                  h('span', null, t('usage.remaining').replace('{pct}', fmtPct(1 - row.usedRatio))),
                  row.resetAt ? h('span', { title: fmtClock(row.resetAt) }, t('usage.resets').replace('{rel}', relTime(row.resetAt, t))) : null,
                ),
              ),
            )
          : h('div', { className: 'kb-hint' }, t('usage.unknown')),
        h(
          'div',
          { className: 'kb-usage-foot' },
          h(Icon, { name: 'clock', size: 11 }),
          h('span', null, `${t('usage.updated')} ${snap && snap.usageAt ? fmtTime(snap.usageAt) : '—'}`),
          stale ? h('span', { className: 'kb-badge warn' }, t('usage.stale')) : null,
        ),
      )
    }

    function SessionRow(props) {
      const { session, active, t, onPick } = props
      const kind = activityKind(session)
      return h(
        'button',
        {
          type: 'button',
          className: 'kb-row',
          'data-active': active ? '1' : '0',
          onClick: () => onPick(session.id),
          title: session.title || session.id,
        },
        h(
          'div',
          { className: 'kb-row-t' },
          kind ? h('span', { className: 'kb-dot', 'data-s': kind === 'turn' ? 'connecting' : 'online' }) : null,
          h('span', { className: 'kb-row-n' }, session.title || session.id),
        ),
        h(
          'div',
          { className: 'kb-row-s' },
          h('span', null, relTime(session.updated_at, t)),
          session.last_turn_outcome ? h('span', null, session.last_turn_outcome) : null,
          kind === 'approval' || kind === 'question'
            ? h('span', { className: 'kb-badge warn' }, t('pending.one'))
            : kind === 'turn'
              ? h('span', { className: 'kb-badge solid' }, t('dot.turn'))
              : null,
        ),
      )
    }

    function ToolCard(props) {
      const { item, t } = props
      const stage = item.stage || ''
      const failed = item.outcome === 'failed' || Boolean(item.error)
      const [open, setOpen] = useState(failed || stage === 'awaiting_approval')
      const [copied, setCopied] = useState(false)
      const stageLabel = failed
        ? t('stage.failed')
        : stage === 'awaiting_approval'
          ? t('stage.awaiting_approval')
          : stage && stage !== 'executing'
            ? t(`stage.${stage}`) || stage
            : item.status === 'ended'
              ? t('stage.done')
              : t('stage.executing')
      const cls = failed ? 'err' : stage === 'awaiting_approval' ? 'warn' : item.status === 'ended' ? 'muted' : 'ok'
      const summary = toolSummary(item)
      const copy = (event) => {
        event.stopPropagation()
        const text = stringify(item.output || item.error || item.input || item.input_text)
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(
            () => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1600)
            },
            () => {},
          )
        }
      }
      return h(
        'div',
        { className: 'kb-tool' },
        h(
          'div',
          { className: 'kb-tool-h', onClick: () => setOpen((v) => !v), role: 'button', tabIndex: 0, onKeyDown: (e) => (e.key === 'Enter' ? setOpen((v) => !v) : null) },
          h(Icon, { name: 'chevron', size: 11, className: 'kb-ico', style: { transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s ease' } }),
          h('span', { className: 'kb-tool-name' }, item.name || 'tool'),
          h('span', { className: 'kb-tool-sum' }, summary),
          h('span', { className: `kb-badge ${cls}` }, stageLabel),
        ),
        open
          ? h(
              'div',
              { className: 'kb-tool-b open' },
              h(
                'div',
                { className: 'kb-tool-actions' },
                h(
                  'button',
                  { type: 'button', className: 'kb-btn ghost small', onClick: copy },
                  h(Icon, { name: copied ? 'check' : 'copy', size: 11 }),
                  copied ? t('btn.copied') : t('btn.copy'),
                ),
              ),
              item.input_text || item.input
                ? h('pre', { className: 'kb-pre' }, stringify(item.input_text || item.input))
                : null,
              item.output ? h('pre', { className: 'kb-pre' }, stringify(item.output)) : null,
              item.error ? h('pre', { className: 'kb-pre err' }, stringify(item.error)) : null,
            )
          : null,
      )
    }

    function ItemView(props) {
      const { item, t } = props
      if (!item) return null
      if (item.type === 'user_message') {
        const fromDsh = (item.prompt_ids || []).some((id) => String(id).startsWith('dsh-'))
        return h(
          'div',
          { className: 'kb-item kb-msg user' },
          h(
            'div',
            { className: 'kb-bubble' },
            h(
              'div',
              { className: 'kb-who' },
              h('span', null, t('role.you')),
              fromDsh ? h('span', { className: 'kb-badge warn' }, t('role.fromDsh')) : null,
            ),
            item.text || '',
          ),
        )
      }
      if (item.type === 'assistant_message') {
        return h(
          'div',
          { className: 'kb-item kb-msg assistant' },
          h('div', { className: 'kb-avatar' }, h(Icon, { name: 'spark', size: 12 })),
          h(
            'div',
            { className: 'kb-msg-body' },
            h('div', { className: 'kb-who' }, t('role.kimi')),
            h('div', null, item.text || ''),
          ),
        )
      }
      if (item.type === 'reasoning') {
        return h(
          'details',
          { className: 'kb-item kb-reason' },
          h('summary', null, `${t('reason.label')} · ${(item.text || '').length}`),
          h('div', { style: { marginTop: 4 } }, item.text || ''),
        )
      }
      if (item.type === 'tool_call') return h('div', { className: 'kb-item' }, h(ToolCard, { item, t }))
      if (item.type === 'notification' || item.type === 'system') {
        return h('div', { className: 'kb-item kb-notice' }, item.text || item.title || item.type)
      }
      return null
    }

    function TurnView(props) {
      const { turn, t } = props
      const items = Array.isArray(turn.items) ? turn.items : []
      const status = turnStatus(turn, t)
      const ordinal = turn.ordinal === undefined || turn.ordinal === Number.MAX_SAFE_INTEGER ? '?' : turn.ordinal
      return h(
        'div',
        { className: 'kb-turn' },
        h(
          'div',
          { className: 'kb-turn-h' },
          h('span', { className: 'kb-turn-no' }, t('turn.label').replace('{n}', String(ordinal))),
          h('span', { className: `kb-badge ${status.cls}` }, t(status.key)),
          turn.duration_ms ? h('span', null, fmtDuration(turn.duration_ms, t)) : null,
          turn.error && turn.error.message ? h('span', { className: 'kb-err' }, turn.error.message) : null,
        ),
        items.map((item, index) => h(ItemView, { key: item.item_id || `${turn.turn_id}-${index}`, item, t })),
      )
    }

    function ApprovalCard(props) {
      const { entry, t, disabled, onAnswer, onRefresh } = props
      const request = entry.request || {}
      const display = describeToolInput(request.tool_input_display)
      const expiresMs = request.expires_at ? Date.parse(request.expires_at) : 0
      const [now, setNow] = useState(Date.now())
      const [failure, setFailure] = useState('')
      const [pending, setPending] = useState('')
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])
      const expired = expiresMs > 0 && expiresMs < now
      const answer = async (decision) => {
        setPending(decision)
        setFailure('')
        try {
          await onAnswer(entry.interactionId, decision)
        } catch (err) {
          // 关键：只有服务端确认后才显示成功。失败就把真实原因留在卡片里，绝不出现反向文案。
          setFailure(err && err.message ? err.message : String(err))
        } finally {
          setPending('')
        }
      }
      const busy = Boolean(pending) || Boolean(disabled)
      return h(
        'div',
        { className: 'kb-approve' },
        h(
          'div',
          { className: 'kb-approve-h' },
          h(Icon, { name: 'shield', size: 14 }),
          h('span', null, t('approval.title')),
          h('span', { className: 'kb-badge warn' }, request.tool_name || entry.kind),
          h('span', { className: 'kb-spacer' }),
          expiresMs && !expired ? h('span', { className: 'kb-muted', style: { fontSize: 11 } }, t('approval.expiresIn').replace('{time}', fmtCountdown(expiresMs - now, t))) : null,
        ),
        h('div', { className: 'kb-approve-sub' }, t('approval.subtitle')),
        request.action ? h('div', { className: 'kb-hint', style: { marginTop: 4 } }, request.action) : null,
        display ? h('div', { className: 'kb-approve-b' }, display) : null,
        expired ? h('div', { className: 'kb-err', style: { marginTop: 5, fontSize: 11.5 } }, t('approval.expired')) : null,
        failure
          ? h(
              'div',
              { className: 'kb-err', style: { marginTop: 5, fontSize: 11.5, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', null, t('approval.failed').replace('{msg}', failure)),
              h('button', { type: 'button', className: 'kb-btn ghost small', onClick: onRefresh }, t('approval.refresh')),
            )
          : null,
        h(
          'div',
          { className: 'kb-approve-foot' },
          h(
            'button',
            { type: 'button', className: 'kb-btn primary', disabled: busy || expired, onClick: () => answer('approved') },
            h(Icon, { name: 'check', size: 12 }),
            t('btn.approve'),
          ),
          h(
            'button',
            { type: 'button', className: 'kb-btn danger', disabled: busy || expired, onClick: () => answer('rejected') },
            h(Icon, { name: 'x', size: 12 }),
            t('btn.reject'),
          ),
          h(
            'button',
            { type: 'button', className: 'kb-btn ghost', disabled: busy || expired, onClick: () => answer('cancelled') },
            t('btn.cancelWait'),
          ),
          h('span', { className: 'kb-spacer' }),
          h('span', { className: 'kb-hint' }, t('approval.tool')),
        ),
      )
    }

    function EmptyState(props) {
      const { icon, title, hint, children } = props
      return h(
        'div',
        { className: 'kb-empty' },
        h('div', { className: 'kb-empty-ico' }, h(Icon, { name: icon || 'spark', size: 20 })),
        title ? h('div', { className: 'kb-empty-t' }, title) : null,
        hint ? h('div', { className: 'kb-empty-d' }, hint) : null,
        children || null,
      )
    }

    function Skeleton() {
      return h('div', { className: 'kb-skel' }, h('i', null), h('i', null), h('i', null), h('i', null))
    }

    // ---------------------------------------------------------------- settings / create
    function SettingsView(props) {
      const { settings, models, snap, t, busy, onSave, onClose } = props
      const [draft, setDraft] = useState(Object.assign({}, settings))
      useEffect(() => {
        setDraft(Object.assign({}, settings))
      }, [settings])
      const set = (key) => (event) => {
        const target = event.target
        const value = target.type === 'checkbox' ? target.checked : target.value
        setDraft((prev) => Object.assign({}, prev, { [key]: value }))
      }
      const conn = snap && snap.conn ? snap.conn : null
      return h(
        'div',
        { className: 'kb-overlay' },
        h(
          'div',
          { className: 'kb-sheet' },
          h(
            'div',
            { className: 'kb-sheet-h' },
            h(Icon, { name: 'settings', size: 15 }),
            h('span', { className: 'kb-sheet-t' }, t('form.title')),
            h('span', { className: 'kb-spacer' }),
            h('button', { type: 'button', className: 'kb-ibtn', onClick: onClose, title: t('btn.close'), 'aria-label': t('btn.close') }, h(Icon, { name: 'x', size: 14 })),
          ),
          h(
            'div',
            { className: 'kb-form' },
            h(
              'div',
              { className: 'kb-group' },
              h('div', { className: 'kb-group-h' }, t('form.conn')),
              conn
                ? h(
                    'div',
                    { className: 'kb-conn' },
                    h('b', null, 'origin'),
                    h('span', null, conn.origin || ''),
                    h('b', null, 'version'),
                    h('span', null, `${conn.version || ''} · ${conn.product || ''}`),
                    h('b', null, 'server'),
                    h('span', null, `${conn.serverId || ''} · pid ${conn.pid || ''}`),
                  )
                : h('div', { className: 'kb-hint' }, t('form.connNone')),
              h(
                'label',
                { className: 'kb-check' },
                h('input', { type: 'checkbox', checked: Boolean(draft.autoStart), onChange: set('autoStart') }),
                h('span', null, t('form.autoStart')),
              ),
              h('div', { className: 'kb-hint', style: { marginLeft: 22 } }, t('form.autoStartHint')),
            ),
            h(
              'div',
              { className: 'kb-group' },
              h('div', { className: 'kb-group-h' }, t('form.defaults')),
              h(
                'div',
                { className: 'kb-field' },
                h('label', null, t('form.defaultModel')),
                h(
                  'select',
                  { className: 'kb-select', value: draft.defaultModel || '', onChange: set('defaultModel') },
                  h('option', { value: '' }, '—'),
                  (models || []).map((m) =>
                    h('option', { key: `${m.provider}/${m.model}`, value: `${m.provider}/${m.model}` }, `${m.display_name || m.model} (${m.provider}/${m.model})`),
                  ),
                  draft.defaultModel && !(models || []).some((m) => `${m.provider}/${m.model}` === draft.defaultModel)
                    ? h('option', { value: draft.defaultModel }, draft.defaultModel)
                    : null,
                ),
              ),
              h(
                'div',
                { className: 'kb-field' },
                h('label', null, t('form.defaultMode')),
                h(
                  'select',
                  { className: 'kb-select', value: draft.defaultPermissionMode || 'manual', onChange: set('defaultPermissionMode') },
                  h('option', { value: 'manual' }, t('session.manual')),
                  h('option', { value: 'auto' }, t('session.auto')),
                  h('option', { value: 'yolo' }, t('session.yolo')),
                ),
              ),
              h(
                'div',
                { className: 'kb-field' },
                h('label', null, t('form.defaultCwd')),
                h('input', { className: 'kb-input', value: draft.defaultCwd || '', onChange: set('defaultCwd'), placeholder: t('form.hint.cwd') }),
              ),
            ),
            h(
              'div',
              { className: 'kb-group' },
              h('div', { className: 'kb-group-h' }, t('form.advanced')),
              h(
                'div',
                { className: 'kb-field' },
                h('label', null, t('form.pollMs')),
                h('input', { className: 'kb-input', type: 'number', min: 1000, max: 60000, step: 500, value: draft.pollMs || 5000, onChange: set('pollMs') }),
                h('div', { className: 'kb-hint' }, t('form.pollMsHint')),
              ),
              h(
                'div',
                { className: 'kb-field' },
                h('label', null, t('form.kimiBin')),
                h('input', { className: 'kb-input', value: draft.kimiBin || '', onChange: set('kimiBin') }),
                h('div', { className: 'kb-hint' }, t('form.kimiBinHint')),
              ),
            ),
            h(
              'div',
              { className: 'kb-actions' },
              h('span', { className: 'kb-spacer' }),
              h('button', { type: 'button', className: 'kb-btn ghost', onClick: onClose }, t('btn.close')),
              h(
                'button',
                { type: 'button', className: 'kb-btn primary', disabled: Boolean(busy), onClick: () => onSave(Object.assign({}, draft, { pollMs: Number(draft.pollMs) || 5000 })) },
                t('btn.save'),
              ),
            ),
          ),
        ),
      )
    }

    function CreateView(props) {
      const { models, settings, t, busy, onCreate, onClose } = props
      const [draft, setDraft] = useState({
        title: '',
        cwd: (settings && settings.defaultCwd) || '',
        model: (settings && settings.defaultModel) || '',
        permissionMode: (settings && settings.defaultPermissionMode) || 'manual',
      })
      const set = (key) => (event) => {
        const value = event.target.value
        setDraft((prev) => Object.assign({}, prev, { [key]: value }))
      }
      return h(
        'div',
        { className: 'kb-overlay' },
        h(
          'div',
          { className: 'kb-sheet' },
          h(
            'div',
            { className: 'kb-sheet-h' },
            h(Icon, { name: 'plus', size: 15 }),
            h('span', { className: 'kb-sheet-t' }, t('form.createTitle')),
            h('span', { className: 'kb-spacer' }),
            h('button', { type: 'button', className: 'kb-ibtn', onClick: onClose, title: t('btn.close'), 'aria-label': t('btn.close') }, h(Icon, { name: 'x', size: 14 })),
          ),
          h(
            'div',
            { className: 'kb-form' },
            h(
              'div',
              { className: 'kb-field' },
              h('label', null, t('form.titleLabel')),
              h('input', { className: 'kb-input', value: draft.title, onChange: set('title'), placeholder: t('form.titlePlaceholder') }),
            ),
            h(
              'div',
              { className: 'kb-field' },
              h('label', null, t('form.cwdLabel')),
              h('input', { className: 'kb-input', value: draft.cwd, onChange: set('cwd'), placeholder: t('form.hint.cwd') }),
            ),
            h(
              'div',
              { className: 'kb-field' },
              h('label', null, t('form.modelLabel')),
              h(
                'select',
                { className: 'kb-select', value: draft.model, onChange: set('model') },
                h('option', { value: '' }, '—'),
                (models || []).map((m) =>
                  h('option', { key: `${m.provider}/${m.model}`, value: `${m.provider}/${m.model}` }, `${m.display_name || m.model} (${m.provider}/${m.model})`),
                ),
              ),
            ),
            h(
              'div',
              { className: 'kb-field' },
              h('label', null, t('form.modeLabel')),
              h(
                'select',
                { className: 'kb-select', value: draft.permissionMode, onChange: set('permissionMode') },
                h('option', { value: 'manual' }, t('session.manual')),
                h('option', { value: 'auto' }, t('session.auto')),
                h('option', { value: 'yolo' }, t('session.yolo')),
              ),
              h('div', { className: 'kb-hint' }, t('form.modeHint')),
            ),
            h(
              'div',
              { className: 'kb-actions' },
              h('span', { className: 'kb-spacer' }),
              h('button', { type: 'button', className: 'kb-btn ghost', onClick: onClose }, t('btn.close')),
              h(
                'button',
                { type: 'button', className: 'kb-btn primary', disabled: Boolean(busy), onClick: () => onCreate(draft) },
                h(Icon, { name: 'plus', size: 12 }),
                t('btn.create'),
              ),
            ),
          ),
        ),
      )
    }

    // ---------------------------------------------------------------- bridge hook
    function useBridge() {
      const [snap, setSnap] = useState(null)
      const [timeline, setTimeline] = useState(emptyTimeline)
      const [sseDown, setSseDown] = useState(false)
      const [sseRestored, setSseRestored] = useState(false)
      const [lastEventAt, setLastEventAt] = useState(0)
      const [error, setError] = useState('')
      const [bootError, setBootError] = useState('')
      const [busy, setBusy] = useState('')
      const [liveNonce, setLiveNonce] = useState(0)
      const watchRef = useRef(null)
      const loadSeq = useRef(0)
      const aliveRef = useRef(true)
      const snapRef = useRef(null)

      const fail = useCallback((err) => {
        setError(err && err.message ? err.message : String(err))
      }, [])

      // 时间线加载带「请求代次」：快速点 A→B 时，A 的慢响应回来会被丢弃，绝不会覆盖 B。
      const loadTimeline = useCallback(async (sid, opts) => {
        const options = opts || {}
        if (!sid) {
          setTimeline(emptyTimeline())
          return
        }
        const seq = ++loadSeq.current
        if (!options.quiet) {
          setTimeline((prev) =>
            prev.session && prev.session.id === sid ? Object.assign({}, prev, { loading: true }) : Object.assign(emptyTimeline(), { loading: true, sessionId: sid }),
          )
        }
        try {
          const qs = options.before !== undefined ? `?before=${encodeURIComponent(options.before)}` : ''
          const data = await api(`/sessions/${encodeURIComponent(sid)}/timeline${qs}`)
          if (!aliveRef.current || seq !== loadSeq.current) return
          if (watchRef.current && sid !== watchRef.current) return
          setTimeline((prev) => {
            const incoming = normTurns(data.turns)
            const older = options.before !== undefined && prev.session && prev.session.id === sid
            const merged = older ? normTurns(older ? [...incoming, ...(prev.turns || [])] : incoming) : incoming
            return {
              session: data.session || (prev.session && prev.session.id === sid ? prev.session : null),
              agent: older ? prev.agent : null,
              context: older ? prev.context : null,
              turns: merged,
              pending: (data.pending || []).map(normPending),
              notices: older ? prev.notices : [],
              loaded: true,
              loading: false,
              hasMore: Boolean(data.hasMore),
              minOrdinal: merged.length ? Number(merged[0].ordinal) : null,
            }
          })
        } catch (err) {
          if (!aliveRef.current || seq !== loadSeq.current) return
          setTimeline((prev) => Object.assign({}, prev, { loading: false }))
          fail(err)
        }
      }, [fail])

      const applyState = useCallback(
        (next) => {
          if (!next) return
          snapRef.current = next
          setSnap(next)
          const sid = next.watch ? next.watch.sessionId : null
          if (sid !== watchRef.current) {
            watchRef.current = sid
            loadTimeline(sid)
          }
        },
        [loadTimeline],
      )

      const boot = useCallback(() => {
        setBootError('')
        api('/state')
          .then((data) => {
            if (!aliveRef.current) return
            applyState(data)
          })
          .catch((err) => {
            if (!aliveRef.current) return
            setBootError(err && err.message ? err.message : String(err))
          })
      }, [applyState])

      useEffect(() => {
        aliveRef.current = true
        boot()

        const es = new EventSource('/kimi/api/events')
        const on = (name, fn) =>
          es.addEventListener(name, (event) => {
            let data = null
            try {
              data = JSON.parse(event.data)
            } catch {
              return
            }
            setLastEventAt(Date.now())
            fn(data)
          })

        on('state', (data) => applyState(data))
        on('sessions', (data) => setSnap((prev) => (prev ? Object.assign({}, prev, { sessions: data }) : prev)))
        on('usage', (data) => setSnap((prev) => (prev ? Object.assign({}, prev, { usage: data.usage, usageAt: data.at }) : prev)))
        on('watch', (data) => {
          watchRef.current = data.sessionId || null
          setSnap((prev) => (prev ? Object.assign({}, prev, { watch: { sessionId: data.sessionId, follow: data.follow } }) : prev))
          loadTimeline(data.sessionId)
        })
        on('frame', (data) => setTimeline((prev) => reduceFrame(prev, data)))
        on('notice', (data) => setTimeline((prev) => Object.assign({}, prev, { notices: prev.notices.concat([data]).slice(-8) })))
        es.onopen = () => {
          setSseRestored((was) => {
            if (was) return true
            return false
          })
          setSseDown((was) => {
            if (was) {
              setSseRestored(true)
              setTimeout(() => setSseRestored(false), 2500)
            }
            return false
          })
        }
        es.onerror = () => setSseDown(true)

        return () => {
          aliveRef.current = false
          es.close()
        }
      }, [applyState, boot, loadTimeline, liveNonce])

      // SSE 断开时降级为 2.5 秒轮询；恢复后上方横幅会短暂告知「已恢复实时更新」。
      useEffect(() => {
        if (!sseDown) return undefined
        const timer = setInterval(() => {
          api('/state')
            .then((data) => applyState(data))
            .catch(() => {})
          if (watchRef.current) loadTimeline(watchRef.current, { quiet: true })
        }, 2500)
        return () => clearInterval(timer)
      }, [sseDown, applyState, loadTimeline])

      const run = useCallback(
        async (tag, fn) => {
          setBusy(tag)
          setError('')
          try {
            return await fn()
          } catch (err) {
            fail(err)
            throw err
          } finally {
            setBusy('')
          }
        },
        [fail],
      )

      const sidOf = () => (snapRef.current && snapRef.current.watch ? snapRef.current.watch.sessionId : null)

      const actions = {
        boot,
        refresh: () =>
          run('refresh', async () => {
            const data = await api('/refresh', { method: 'POST', body: {} })
            if (data && data.state) applyState(data.state)
            const sid = sidOf()
            if (sid) await loadTimeline(sid, { quiet: true })
          }),
        reconnect: () =>
          run('connect', async () => {
            const data = await api('/connect', { method: 'POST', body: { force: true } })
            if (data && data.state) applyState(data.state)
            const sid = sidOf()
            if (sid) await loadTimeline(sid, { quiet: true })
          }),
        reconnectLive: () => {
          setSseDown(false)
          setLiveNonce((n) => n + 1)
        },
        watch: (sid) =>
          run('watch', async () => {
            await api('/watch', { method: 'POST', body: { sessionId: sid } })
          }),
        followLatest: () =>
          run('watch', async () => {
            await api('/watch', { method: 'POST', body: { sessionId: 'auto' } })
          }),
        // 显式传入目标会话：即使请求途中 watch 变了，也不会把消息发到另一个会话。
        send: (sid, text) =>
          run('send', async () => {
            if (!sid) throw new Error('no session')
            return api(`/sessions/${encodeURIComponent(sid)}/prompt`, { method: 'POST', body: { text } })
          }),
        steer: (sid, text) =>
          run('steer', async () => {
            if (!sid) throw new Error('no session')
            return api(`/sessions/${encodeURIComponent(sid)}/steer`, { method: 'POST', body: { text } })
          }),
        stop: (sid) =>
          run('stop', async () => {
            if (!sid) throw new Error('no session')
            return api(`/sessions/${encodeURIComponent(sid)}/cancel`, { method: 'POST', body: {} })
          }),
        answer: async (sid, interactionId, decision, feedback) => {
          if (!sid) throw new Error('no session')
          setBusy(`answer:${interactionId}`)
          try {
            const result = await api(`/sessions/${encodeURIComponent(sid)}/approval`, {
              method: 'POST',
              body: { interactionId, decision, feedback },
            })
            await loadTimeline(sid, { quiet: true })
            return result
          } finally {
            setBusy('')
          }
        },
        createSession: (payload) =>
          run('create', async () => {
            const data = await api('/sessions', { method: 'POST', body: payload })
            const created = (data && data.session) || null
            if (created && created.id) {
              watchRef.current = created.id
              await loadTimeline(created.id)
            }
            return created
          }),
        saveSettings: (patch) =>
          run('settings', async () => {
            const data = await api('/settings', { method: 'POST', body: patch })
            if (data && data.settings) {
              setSnap((prev) => (prev ? Object.assign({}, prev, { settings: data.settings }) : prev))
            }
            return data ? data.settings : null
          }),
        loadMoreSessions: () =>
          run('more', async () => {
            const data = await api('/sessions/more', { method: 'POST', body: {} })
            return data
          }),
        searchSessions: (q) => api(`/sessions?q=${encodeURIComponent(q)}`),
      }

      return {
        snap,
        timeline,
        sseDown,
        sseRestored,
        lastEventAt,
        error,
        bootError,
        busy,
        actions,
        clearError: () => setError(''),
        reload: loadTimeline,
      }
    }


    /**
     * 让面板自己撑满宿主给的可见区域。
     *
     * 为什么需要它：宿主把插件面板塞进 main 槽时，外层容器的高度并不总是「确定值」。
     * 一旦某一层变成 auto（窗口刚变过尺寸、抽屉/全局面板切换的中间态），
     * 我们身上那句 height:100% 就会退化成「按内容算高」——
     * 内容少的时候塌成只剩顶栏，内容多的时候又会把整页撑出滚动条。
     *
     * 做法参照 Kimi 自己的 webui：外壳先钉死一个确定高度（position:fixed + 100dvh），
     * 里面的每一栏再 min-height:0 + flex。我们没法改宿主外壳，
     * 就退一步：量一次「宿主真实给的高度」，不可信时用视口兜底，写回内联高度。
     */
    function useFillHeight() {
      // 用 state 存节点：首次加载态和正常态是两棵不同的 DOM，节点会整个换掉。
      // 只靠 useRef + 空依赖，effect 只会在第一次挂载时跑一遍，换了节点就再也不会量。
      const [el, setEl] = useState(null)
      const ref = useCallback((node) => setEl(node), [])
      useEffect(() => {
        if (!el) return undefined
        let raf = 0
        let timer = 0
        let dead = false
        const measureHost = () => {
          // 跳过 display:contents 的包装层（它没有自己的盒子），找第一个真实的容器。
          let node = el.parentElement
          while (node && node !== document.body) {
            const style = window.getComputedStyle(node)
            if (style.display !== 'contents') return node.getBoundingClientRect().height
            node = node.parentElement
          }
          return 0
        }
        const apply = () => {
          raf = 0
          timer = 0
          if (dead) return
          const rect = el.getBoundingClientRect()
          const room = Math.round(window.innerHeight - Math.max(0, Math.round(rect.top)))
          if (room < 240) return // 窗口本来就极矮时不要硬撑，交给正常文档流
          const hostHeight = measureHost()
          // 宿主给的高度可信（>=240 且不超过视口太多）就用宿主的；否则用视口兜底。
          const target = hostHeight >= 240 && hostHeight <= room + 2 ? Math.round(hostHeight) : room
          el.style.height = target + 'px'
        }
        // 后台标签页里 requestAnimationFrame 会被完全挂起（浏览器不渲染），
        // 只排 rAF 的话面板在后台打开时就永远量不到高度。可见时用 rAF 合并多次触发，
        // 不可见时退化成 setTimeout，保证「一挂载就量一次」。
        const schedule = () => {
          if (dead || raf || timer) return
          if (document.visibilityState === 'visible') raf = window.requestAnimationFrame(apply)
          else timer = window.setTimeout(apply, 0)
        }
        apply() // 先同步量一次：挂载那一刻就要有确定高度，不能等下一帧
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
        if (observer) {
          observer.observe(el)
          const host = el.parentElement
          if (host) observer.observe(host)
        }
        window.addEventListener('resize', schedule)
        document.addEventListener('visibilitychange', schedule)
        const viewport = window.visualViewport
        if (viewport) viewport.addEventListener('resize', schedule)
        return () => {
          dead = true
          if (raf) window.cancelAnimationFrame(raf)
          if (timer) window.clearTimeout(timer)
          if (observer) observer.disconnect()
          window.removeEventListener('resize', schedule)
          document.removeEventListener('visibilitychange', schedule)
          if (viewport) viewport.removeEventListener('resize', schedule)
        }
      }, [el])
      return ref
    }

    // ---------------------------------------------------------------- panel
    function KimiPanel(props) {
      const t = props && props.t ? props.t : (key) => ZH[key] || key
      const bridge = useBridge()
      const { snap, timeline, sseDown, sseRestored, lastEventAt, error, bootError, busy, actions } = bridge
      const [draft, setDraft] = useState('')
      const [view, setView] = useState(null)
      const [toasts, setToasts] = useState([])
      const [query, setQuery] = useState('')
      const [searchHits, setSearchHits] = useState(null)
      const [searching, setSearching] = useState(false)
      const [showLatest, setShowLatest] = useState(false)
      const [newCount, setNewCount] = useState(0)
      const draftsRef = useRef(new Map())
      const scrollRef = useRef(null)
      const nearBottomRef = useRef(true)
      const lastSessionRef = useRef(null)
      const itemSigRef = useRef(0)
      const rootRef = useFillHeight()

      const session = timeline.session
      const agent = timeline.agent
      const running = Boolean(session && session.activity === 'turn')
      const approvals = timeline.pending.filter((p) => p.kind === 'approval' || (p.request && p.request.questions))
      const status = snap ? snap.status : bootError ? 'error' : 'connecting'
      const online = status === 'online'
      const watch = snap && snap.watch ? snap.watch : { sessionId: null, follow: true }
      const sessions = snap && snap.sessions && snap.sessions.items ? snap.sessions.items : []
      const sessionTotal = snap && snap.sessions && snap.sessions.total ? snap.sessions.total : sessions.length
      const models = snap && snap.models ? snap.models : []
      const settings = snap && snap.settings ? snap.settings : {}
      const pendingSessions = useMemo(() => sessions.filter((s) => s.pending_interaction && s.pending_interaction !== 'none'), [sessions])

      const toast = useCallback((message, level) => {
        const id = `${Date.now()}-${Math.random()}`
        setToasts((prev) => prev.concat([{ id, message, level: level || 'ok' }]).slice(-3))
        setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 4200)
      }, [])

      useEffect(() => {
        if (!error) return undefined
        const timer = setTimeout(() => bridge.clearError(), 9000)
        return () => clearTimeout(timer)
      }, [error, bridge])

      // 每个会话一份草稿：切换会话时不丢字，也不会把 A 的草稿发给 B。
      useEffect(() => {
        const id = session && session.id ? session.id : null
        const prevId = lastSessionRef.current
        if (prevId && prevId !== id) draftsRef.current.set(prevId, draft)
        lastSessionRef.current = id
        setDraft(id ? draftsRef.current.get(id) || '' : '')
        nearBottomRef.current = true
        setShowLatest(false)
        setNewCount(0)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [session && session.id])

      const itemSig = useMemo(() => {
        let n = 0
        for (const turn of timeline.turns) {
          n += (turn.items || []).length * 1000
          for (const item of turn.items || []) n += String(item.text || '').length + String(item.output || '').length
        }
        return n
      }, [timeline.turns])

      // 滚动跟随：不只监听「新 item」，也监听流式文字增长；用户向上翻时不抢滚动。
      useEffect(() => {
        const node = scrollRef.current
        if (!node) return
        const grew = itemSig > itemSigRef.current
        itemSigRef.current = itemSig
        if (!grew) return
        if (nearBottomRef.current) {
          node.scrollTop = node.scrollHeight
        } else {
          setNewCount((n) => n + 1)
          setShowLatest(true)
        }
      }, [itemSig])

      const onScroll = () => {
        const node = scrollRef.current
        if (!node) return
        const near = node.scrollHeight - node.scrollTop - node.clientHeight < 120
        nearBottomRef.current = near
        if (near && showLatest) {
          setShowLatest(false)
          setNewCount(0)
        }
      }

      const scrollToLatest = () => {
        const node = scrollRef.current
        if (node) node.scrollTop = node.scrollHeight
        nearBottomRef.current = true
        setShowLatest(false)
        setNewCount(0)
      }

      // 搜索：先走服务端全文检索；失败/为空则退回本地过滤（至少能搜已加载的 100 条）。
      useEffect(() => {
        const q = query.trim()
        if (q.length < 2) {
          setSearchHits(null)
          setSearching(false)
          return undefined
        }
        let alive = true
        setSearching(true)
        const timer = setTimeout(() => {
          actions
            .searchSessions(q)
            .then((data) => {
              if (!alive) return
              const items = (data && (data.items || data.sessions)) || []
              setSearchHits(items)
            })
            .catch(() => {
              if (alive) setSearchHits(null)
            })
            .finally(() => {
              if (alive) setSearching(false)
            })
        }, 280)
        return () => {
          alive = false
          clearTimeout(timer)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [query])

      const visibleSessions = useMemo(() => {
        const q = query.trim().toLowerCase()
        if (!q) return sessions
        if (searchHits) return searchHits
        return sessions.filter((s) => `${s.title || ''} ${s.cwd || ''}`.toLowerCase().includes(q))
      }, [sessions, query, searchHits])

      const submit = async (mode) => {
        const text = draft.trim()
        const sid = session && session.id
        if (!text || !sid) return
        const runner = mode === 'steer' ? actions.steer : actions.send
        try {
          await runner(sid, text)
          draftsRef.current.set(sid, '')
          setDraft('')
          toast(mode === 'steer' ? t('toast.sent') : t('toast.sent'), 'ok')
        } catch (err) {
          // 失败时草稿保留在输入框里，用户可以直接重试；错误条常驻直到下一次成功。
          setDraft(text)
        }
      }

      const onKeyDown = (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault()
          if (!busy && online && !running) submit('send')
          else if (!busy && online && running && draft.trim()) submit('steer')
        }
      }

      const answer = async (interactionId, decision) => {
        const sid = session && session.id
        try {
          await actions.answer(sid, interactionId, decision)
          toast(decision === 'approved' ? t('toast.approved') : decision === 'rejected' ? t('toast.rejected') : t('toast.cancelled'), 'ok')
        } catch (err) {
          const message = err && err.message ? err.message : String(err)
          toast(message, 'error')
          throw err
        }
      }

      const createSession = async (payload) => {
        try {
          const created = await actions.createSession(payload)
          if (created) {
            setView(null)
            toast(t('toast.created'), 'ok')
          }
        } catch {
          /* error 已由 bridge 展示 */
        }
      }

      const saveSettings = async (patch) => {
        try {
          const saved = await actions.saveSettings(patch)
          if (saved) {
            setView(null)
            toast(t('toast.saved'), 'ok')
          }
        } catch {
          /* error 已由 bridge 展示 */
        }
      }

      const header = h(
        'div',
        { className: 'kb-head' },
        h(
          'div',
          { className: 'kb-brand' },
          h('span', { className: 'kb-dot', 'data-s': status }),
          h('span', { className: 'kb-title' }, t('app.title')),
          snap && snap.conn && snap.conn.version ? h('span', { className: 'kb-badge muted' }, `v${snap.conn.version}`) : null,
        ),
        h('span', { className: 'kb-sub' }, `${t(`status.${status}`)} · ${sseDown ? t('conn.polling') : online ? t('conn.live') : t('conn.stale')}`),
        h('span', { className: 'kb-spacer' }),
        h(
          'button',
          { type: 'button', className: 'kb-ibtn', onClick: () => actions.refresh(), disabled: Boolean(busy), title: t('btn.refresh'), 'aria-label': t('btn.refresh') },
          h(Icon, { name: 'refresh', size: 15 }),
        ),
        h(
          'button',
          { type: 'button', className: 'kb-ibtn', onClick: () => actions.reconnect(), disabled: Boolean(busy), title: t('btn.reconnect'), 'aria-label': t('btn.reconnect') },
          h(Icon, { name: 'plug', size: 15 }),
        ),
        h(
          'button',
          { type: 'button', className: 'kb-ibtn', onClick: () => setView('settings'), title: t('btn.settings'), 'aria-label': t('btn.settings') },
          h(Icon, { name: 'settings', size: 15 }),
        ),
      )

      // 首屏三态：加载中 / 加载失败 / 正常。失败时给主按钮，不再只有一个短暂 toast。
      if (!snap) {
        return h(
          'div',
          { className: 'kb-root', ref: rootRef },
          h('style', null, CSS),
          header,
          bootError
            ? h(
                'div',
                { className: 'kb-empty' },
                h('div', { className: 'kb-empty-ico' }, h(Icon, { name: 'alert', size: 20 })),
                h('div', { className: 'kb-empty-t' }, t('error.boot')),
                h('div', { className: 'kb-empty-d' }, `${t('error.bootHint')}\n${bootError}`),
                h(
                  'div',
                  { className: 'kb-actions' },
                  h('button', { type: 'button', className: 'kb-btn primary', onClick: actions.boot }, t('btn.reload')),
                  h('button', { type: 'button', className: 'kb-btn', onClick: () => actions.reconnect() }, t('btn.reconnect')),
                ),
              )
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } },
                h(
                  'div',
                  { className: 'kb-empty', style: { flex: 'none', paddingBottom: 0 } },
                  h('div', { className: 'kb-empty-t' }, t('empty.connecting')),
                  h('div', { className: 'kb-empty-d' }, t('empty.connectingHint')),
                ),
                h(Skeleton, null),
              ),
        )
      }

      const left = h(
        'aside',
        { className: 'kb-left' },
        h(PressureCard, { snap, t, busy: Boolean(busy), onRefresh: () => actions.refresh() }),
        pendingSessions.length
          ? h(
              'div',
              { className: 'kb-pending' },
              h(
                'div',
                { className: 'kb-pending-h' },
                h(Icon, { name: 'alert', size: 12 }),
                h('span', null, t('pending.title')),
                h('span', { className: 'kb-spacer' }),
                h('span', { className: 'kb-badge warn' }, t('pending.count').replace('{n}', String(pendingSessions.length))),
              ),
              pendingSessions.slice(0, 3).map((s) =>
                h('button', { key: s.id, type: 'button', className: 'kb-pending-row', onClick: () => actions.watch(s.id), title: s.title || s.id }, s.title || s.id),
              ),
            )
          : null,
        h(
          'div',
          { className: 'kb-list-h' },
          h('span', null, t('sessions.title')),
          h('span', { className: 'kb-spacer' }),
          h('span', { className: 'kb-count' }, t('sessions.count').replace('{shown}', String(visibleSessions.length)).replace('{total}', String(sessionTotal))),
          h(
            'button',
            { type: 'button', className: 'kb-btn ghost small', onClick: () => setView('create'), disabled: Boolean(busy), title: t('btn.newSession') },
            h(Icon, { name: 'plus', size: 11 }),
            t('btn.newSession'),
          ),
        ),
        h(
          'div',
          { className: 'kb-search' },
          h(Icon, { name: 'search', size: 13 }),
          h('input', { value: query, onChange: (e) => setQuery(e.target.value), placeholder: t('sessions.search'), 'aria-label': t('sessions.search') }),
          searching ? h('span', { className: 'kb-badge muted' }, '…') : null,
          query ? h('button', { type: 'button', className: 'kb-ibtn', style: { width: 18, height: 18 }, onClick: () => setQuery(''), title: t('btn.close'), 'aria-label': t('btn.close') }, h(Icon, { name: 'x', size: 10 })) : null,
        ),
        h(
          'div',
          { className: 'kb-follow' },
          h(
            'button',
            {
              type: 'button',
              className: 'kb-switch',
              'data-on': watch.follow ? '1' : '0',
              onClick: () => (watch.follow ? actions.watch(session ? session.id : '') : actions.followLatest()),
              title: watch.follow ? t('sessions.followHint') : t('sessions.pinHint'),
              'aria-label': watch.follow ? t('sessions.follow') : t('sessions.pin'),
            },
          ),
          h('span', null, watch.follow ? t('sessions.follow') : t('sessions.pinned')),
          h('span', { className: 'kb-spacer' }),
          snap.sessions && snap.sessions.hasMore
            ? h('button', { type: 'button', className: 'kb-btn ghost small', onClick: () => actions.loadMoreSessions().catch(() => {}), disabled: Boolean(busy) }, t('btn.loadMore'))
            : null,
        ),
        h(
          'div',
          { className: 'kb-list' },
          visibleSessions.length
            ? visibleSessions.map((item) => h(SessionRow, { key: item.id, session: item, t, active: session && session.id === item.id, onPick: actions.watch }))
            : h(
                'div',
                { className: 'kb-empty', style: { padding: 18 } },
                h('div', { className: 'kb-empty-d' }, !online ? t('sessions.offline') : searching ? t('sessions.loading') : query ? t('sessions.noMatch') : t('sessions.empty')),
                !query && online
                  ? h('button', { type: 'button', className: 'kb-btn primary small', onClick: () => setView('create') }, t('btn.newSession'))
                  : null,
              ),
        ),
      )

      let rightBody = null
      if (!session) {
        rightBody = h(EmptyState, {
          icon: online ? 'folder' : 'plug',
          title: online ? t('session.none') : t('empty.offline'),
          hint: online ? t('sessions.emptyHint') : t('empty.offlineHint'),
          children: online
            ? h('button', { type: 'button', className: 'kb-btn primary', onClick: () => setView('create') }, t('btn.newSession'))
            : h('button', { type: 'button', className: 'kb-btn primary', onClick: () => actions.reconnect() }, t('btn.reconnect')),
        })
      } else if (timeline.loading && !timeline.loaded) {
        rightBody = h(Skeleton, null)
      } else {
        rightBody = h(
          'div',
          { className: 'kb-main' },
          h(
            'div',
            { className: 'kb-shead' },
            h('span', { className: 'kb-dot', 'data-s': running ? 'connecting' : 'online' }),
            h('span', { className: 'kb-shead-t', title: session.title || session.id }, session.title || session.id),
            h(
              'div',
              { className: 'kb-shead-meta' },
              agent && agent.permission_mode ? h('span', { className: 'kb-chip', 'data-k': agent.permission_mode }, t(`session.${agent.permission_mode}`)) : null,
              agent && agent.model ? h('span', { className: 'kb-chip model' }, agent.model) : null,
              session.cwd ? h('span', { className: 'kb-chip', title: session.cwd }, h(Icon, { name: 'folder', size: 10 }), (session.cwd || '').split('/').slice(-2).join('/')) : null,
            ),
            h('span', { className: 'kb-spacer' }),
            running ? h('span', { className: 'kb-badge warn' }, t('dot.turn')) : h('span', { className: 'kb-badge muted' }, t('dot.idle')),
          ),
          !online
            ? h(
                'div',
                { className: 'kb-banner', 'data-k': 'err' },
                h(Icon, { name: 'alert', size: 12 }),
                h('span', null, `${t('banner.stale').replace('{time}', fmtTime(lastEventAt || (snap && snap.now) || Date.now()))}`),
                h('span', { className: 'kb-spacer' }),
                busy === 'connect' ? h('span', null, t('banner.starting')) : h('button', { type: 'button', className: 'kb-btn small', onClick: () => actions.reconnect(), disabled: Boolean(busy) }, t('btn.reconnect')),
              )
            : null,
          sseDown
            ? h(
                'div',
                { className: 'kb-banner', 'data-k': 'warn' },
                h(Icon, { name: 'alert', size: 12 }),
                h('span', null, t('banner.sse')),
                h('span', { className: 'kb-spacer' }),
                h('button', { type: 'button', className: 'kb-btn small', onClick: actions.reconnectLive }, t('banner.sseRetry')),
              )
            : null,
          sseRestored ? h('div', { className: 'kb-banner' }, h(Icon, { name: 'check', size: 12 }), h('span', null, t('banner.sseRestored'))) : null,
          h(
            'div',
            { className: 'kb-scroll', ref: scrollRef, onScroll },
            h(
              'div',
              { className: 'kb-thread' },
              timeline.hasMore
                ? h(
                    'div',
                    { style: { textAlign: 'center', padding: '4px 0 10px' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'kb-btn small',
                        disabled: Boolean(busy) || timeline.loading,
                        onClick: () => actions.reload(session.id, { before: timeline.minOrdinal }).catch(() => {}),
                      },
                      t('btn.loadEarlier'),
                    ),
                  )
                : null,
              timeline.turns.length ? timeline.turns.map((turn) => h(TurnView, { key: turn.turn_id, turn, t })) : h(EmptyState, { icon: 'spark', title: t('timeline.empty'), hint: t('timeline.emptyHint') }),
              timeline.notices.map((notice) =>
                h('div', { key: notice.id, className: 'kb-notice', 'data-l': notice.level }, `${notice.title}${notice.detail ? ` — ${notice.detail}` : ''}`),
              ),
            ),
          ),
          showLatest
            ? h('button', { type: 'button', className: 'kb-fab', onClick: scrollToLatest }, h(Icon, { name: 'arrowDown', size: 12 }), `${t('btn.backToLatest')}${newCount ? ` · ${newCount}` : ''}`)
            : null,
          approvals.length
            ? h(
                'div',
                { className: 'kb-approve-wrap' },
                approvals.map((entry) => h(ApprovalCard, { key: entry.interactionId, entry, t, disabled: !online, onAnswer: answer, onRefresh: () => actions.reload(session.id, { quiet: true }) })),
              )
            : null,
          h(
            'div',
            { className: 'kb-compose' },
            h(
              'div',
              { className: 'kb-compose-in' },
              h('textarea', {
                className: 'kb-ta',
                value: draft,
                placeholder: t('composer.placeholder'),
                disabled: !online,
                onChange: (event) => {
                  const value = event.target.value
                  setDraft(value)
                  const sid = session && session.id
                  if (sid) draftsRef.current.set(sid, value)
                  // 输入第一笔就钉住当前会话：跟随最新不会带着草稿改换发送目标。
                  if (watch.follow && value) actions.watch(sid).catch(() => {})
                },
                onKeyDown,
                rows: 2,
              }),
              h(
                'div',
                { className: 'kb-actions' },
                h(
                  'button',
                  { type: 'button', className: 'kb-btn primary', disabled: Boolean(busy) || !online || !draft.trim() || running, onClick: () => submit('send') },
                  h(Icon, { name: 'send', size: 12 }),
                  busy === 'send' ? t('composer.sending') : t('btn.send'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'kb-btn', disabled: Boolean(busy) || !online || !running || !draft.trim(), onClick: () => submit('steer') },
                  t('btn.steer'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'kb-btn danger', disabled: Boolean(busy) || !online || !running, onClick: () => actions.stop(session.id).catch(() => {}) },
                  h(Icon, { name: 'stop', size: 11 }),
                  t('btn.stop'),
                ),
                h('span', { className: 'kb-spacer' }),
                h('span', { className: 'kb-sendnote' }, `${t('composer.target').replace('{title}', session.title || session.id)} · ${t('composer.hint')}`),
              ),
              error
                ? h(
                    'div',
                    { className: 'kb-unsent' },
                    h(Icon, { name: 'alert', size: 12 }),
                    h('span', null, t('composer.unsent').replace('{msg}', error)),
                    h('span', { className: 'kb-spacer' }),
                    h('button', { type: 'button', className: 'kb-btn ghost small', onClick: () => submit('send') }, t('composer.retry')),
                    h('button', { type: 'button', className: 'kb-btn ghost small', onClick: () => bridge.clearError() }, t('composer.discard')),
                  )
                : null,
            ),
          ),
        )
      }

      return h(
        'div',
        { className: 'kb-root', ref: rootRef },
        h('style', null, CSS),
        header,
        status !== 'online'
          ? h(
              'div',
              { className: 'kb-banner', 'data-k': 'err' },
              h(Icon, { name: 'alert', size: 12 }),
              h('span', null, `${t('banner.offline')}${snap.lastError ? ` — ${snap.lastError}` : ''}`),
              h('span', { className: 'kb-spacer' }),
              h('button', { type: 'button', className: 'kb-btn small', onClick: () => actions.reconnect(), disabled: Boolean(busy) }, t('btn.reconnect')),
            )
          : null,
        h('div', { className: 'kb-body' }, left, rightBody ? h('section', { className: 'kb-right' }, rightBody) : null),
        h('div', { className: 'kb-toasts' }, toasts.map((item) => h('div', { key: item.id, className: 'kb-toast', 'data-l': item.level }, item.message))),
        view === 'settings' ? h(SettingsView, { settings, models, snap, t, busy, onSave: saveSettings, onClose: () => setView(null) }) : null,
        view === 'create' ? h(CreateView, { settings, models, t, busy, onCreate: createSession, onClose: () => setView(null) }) : null,
      )
    }

    // ---------------------------------------------------------------- plugin half
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-use-kimi: zh dictionary')
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-use-kimi: en dictionary')

        const t = ctx.locale.bind(NS)

        // 侧栏入口：与 main slot 用同一个 id，点它就是选中中央面板。
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: NS,
              order: 60,
              label: () => t('entry.label'),
              locale: NS,
            },
            KimiIcon,
          ),
        )

        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: NS,
              locale: NS,
            },
            KimiPanel,
          ),
        )
      },
    }
  },
})
