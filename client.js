/**
 * client.js — dsh-use-kimi v0.4.0 (browser half): right-sidebar "Kimi 协同" panel.
 *
 * 职责边界（为什么这样切）：
 *   - 浏览器永远看不到 Kimi token、也不直接连 `kimi acp`；这里只调用同源 `/kimi/api/*`
 *     并订阅 `/kimi/api/events`（SSE）。所有 ACP 通信、线程存储、额度读取都在 Host。
 *   - 面板只展示「本 DSH 会话自己的协同线程与任务」，不做全部 Kimi Code 会话浏览。
 *   - Kimi 的审批请求只出现在这里的审批卡；模型工具无法代批（Host 不提供应答工具）。
 *   - 没有 JSX、没有额外依赖：DSH 的模块加载器只给 `require`，约定返回 `{inject, apply}`。
 *
 * 注册（DSH 0.4）：右侧栏 tab 类型 id/kind 与两个 slot 的 key 都等于 TAB_ID（slot 的 key 是
 * 定义 id，不是 kind）。apply 里还挂了一条全局 SSE：当某个任务进入活动状态且该 DSH 会话
 * 正好显示在屏幕上时，自动打开/聚焦「Kimi 协同」tab。
 */
window.__ModuleLoader__.load({
  id: 'dsh-use-kimi',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const NS = 'dsh-use-kimi'
    const TAB_ID = 'dsh-use-kimi'
    const TAB_KIND = 'kimi-collaboration'
    const ACTIVE = { queued: true, running: true, waiting_permission: true, completed: false, failed: false, cancelled: false, interrupted: false }
    // Static reviewer tabs (Kimi review S5). The row is independent from the thread chips
    // row; only the built-in Kimi reviewer exists in this version, so selecting a tab
    // changes nothing about routing/approval — it is the reserved seam for later reviewers.
    const REVIEWERS = [{ id: 'kimi', labelKey: 'reviewer.kimi' }]

    // ---------------------------------------------------------------- dictionaries
    const ZH = {
      'tab.title': 'Kimi 协同',
      'guide.title': 'Kimi 协同',
      'guide.description': '让 Kimi 评审方案、验收成果',
      'panel.subtitle': 'Kimi Code 作为副服务：交任务、看进度、审结果',
      'conn.live': '实时',
      'conn.reconnecting': '重连中',
      'conn.offline': '未连接',
      'btn.refresh': '刷新',
      'btn.newThread': '新线程',
      'btn.settings': '设置',
      'btn.send': '发送',
      'btn.stop': '停止',
      'btn.retry': '重试',
      'btn.copy': '复制',
      'btn.copied': '已复制',
      'btn.resend': '编辑重发',
      'btn.cancelEdit': '取消',
      'btn.save': '保存设置',
      'btn.delete': '删除线程',
      'btn.refreshUsage': '刷新用量',
      'label.usage': 'Kimi 额度',
      'label.threads': '协同线程',
      'label.prompt': '交给 Kimi 的内容',
      'label.result': 'Kimi 返回',
      'label.progress': 'Kimi 的进度',
      'label.thinking': '思考',
      'label.tools': '工具调用',
      'label.permission': 'Kimi 需要你的授权',
      'label.config': '模型 / 思考 / 模式',
      'label.title': '标题',
      'label.source.agent': 'DSH 主 Agent 交办',
      'label.source.panel': '你交办',
      'label.source.user': '你交办',
      'label.background': 'Kimi 后台更新',
      'label.background.hint': '任务之外收到的 Kimi 输出',
      'label.empty.noThread': '还没有协同线程。在下方输入内容即可开始，或让 DSH 主 Agent 调用 kimi_handoff。',
      'label.empty.noTasks': '这个线程还没有任务。在下方输入内容开始第一次协同。',
      'label.empty.noSession': '请先打开一个 DSH 会话，再使用 Kimi 协同面板。',
      'label.settings': '插件设置',
      'label.settings.kimiBin': 'kimi 可执行文件（留空自动查找）',
      'label.settings.defaultCwd': '默认工作目录（留空用 DSH 会话目录）',
      'label.settings.defaultModel': '默认模型（留空用 Kimi 配置）',
      'label.settings.defaultThinking': '默认思考深度',
      'label.settings.defaultMode': '默认审批模式',
      'label.settings.idleMinutes': '空闲回收分钟数（0=不回收）',
      'label.settings.usagePollSeconds': '用量轮询秒数（0=仅手动）',
      'label.mode.default': '手动审批（默认）',
      'label.mode.plan': '计划模式',
      'label.mode.auto': '自动允许',
      'label.mode.yolo': '全部自动',
      'label.model.inherit': '跟随 Kimi 配置',
      'label.thinking.inherit': '跟随 Kimi 配置',
      'label.warning.auto': '自动允许会减少 Kimi 的审批确认，确定切换？',
      'label.usage.unavailable': '未连接 Kimi 服务（不会自动启动）',
      'label.usage.5h': '5 小时',
      'label.usage.7d': '7 天',
      'label.usage.month': '月',
      'label.usage.stale': '旧数据',
      'placeholder.composer': '给 Kimi 发消息 / 追加要求… (Ctrl+Enter 发送)',
      'perm.hint': '这是 Kimi 按它自己的权限规则发起的操作请求，只有你能批准或拒绝。',
      'msg.copied': '已复制到剪贴板',
      'msg.copyFailed': '复制失败',
      'msg.actionFailed': '操作失败：',
      'msg.deleted': '线程已删除',
      'msg.sent': '已交给 Kimi',
      'msg.cancelled': '已请求停止',
      'status.queued': '排队中',
      'status.running': '工作中',
      'status.waiting_permission': '等待你审批',
      'status.completed': '已回复',
      'status.failed': '失败',
      'status.cancelled': '已停止',
      'status.interrupted': '已中断',
      'time.justNow': '刚刚',
      'time.seconds': '{n} 秒',
      'time.minutes': '{n} 分 {s} 秒',
      'time.hours': '{n} 小时 {m} 分',
      'time.resetSoon': '即将重置',
      'time.resetMinutes': '{n} 分钟后重置',
      'time.resetHours': '{n} 小时 {m} 分后重置',
      'label.usage.pressure': '压力',
      'label.usage.pressure.ample': '宽松',
      'label.usage.pressure.normal': '正常',
      'label.usage.pressure.tight': '偏紧',
      'label.usage.pressure.critical': '告急',
      'label.usage.pressure.unknown': '未知',
      'btn.approveOnce': '允许一次',
      'btn.approveAlways': '总是允许',
      'btn.rejectOnce': '拒绝',
      'btn.rejectAlways': '总是拒绝',
      'btn.detail': '详情',
      'btn.collapse': '收起',
      'btn.expand': '展开',
      'btn.expandFull': '展开全文',
      'label.permission.defaultTitle': 'Kimi 请求执行操作',
      'label.tool.input': '输入',
      'label.tool.output': '输出',
      'label.tool.locations': '位置',
      'label.tool.omitted': '（较旧工具详情已省略）',
      'label.tool.omittedCount': '已省略 {n} 个较早工具',
      'label.truncated': '（已截断）',
      'label.resendRevision': '重发',
      'label.resendRoot': '原任务',
      'label.attempt': '第 {n} 次执行',
      'label.edit.resendHint': '发送后生成新的任务记录，不修改历史',
      'label.stopReason': '结束原因',
      'label.contextUsage': '上下文',
      'label.config.actual': '实际生效',
      'label.config.pending': '待生效（下一次任务应用）',
      'label.config.offline': '未连接',
      'label.config.unknown': '未知',
      'label.config.valueDefault': '（默认）',
      'label.config.failed': '切换失败',
      'label.config.expected': '期望',
      'label.config.rollback': '回滚',
      'label.config.rollback.restored': '已恢复到切换前的实际值',
      'label.config.rollback.failed': '恢复失败',
      'label.config.rollback.untouched': '未改动任何实际配置',
      'label.config.unknownReason': '未知原因',
      'label.acp.connected': '已接 Kimi 会话',
      'label.acp.disconnected': '未接 Kimi 会话',
      'reviewer.row': '评审者',
      'reviewer.kimi': 'Kimi Code',
      'reviewer.single': '单评审者',
      'reviewer.hint': '当前版本仅内置 Kimi 评审者；多评审者将在后续版本提供。',
      'composer.newThread': '新线程',
      'msg.settingsSaved': '设置已保存',
      'msg.confirmDelete': '删除该协同线程及其本地任务记录？（不会删除 Kimi 自己的会话文件）',
      'label.selfcheck': '诊断与自检',
      'btn.selfcheck': '运行自检',
      'btn.copyReport': '复制报告',
      'label.selfcheck.running': '自检中…',
      'label.selfcheck.empty': '尚未运行自检',
      'label.selfcheck.checkedAt': '检查时间',
      'label.selfcheck.failed': '自检请求失败：',
      'selfcheck.status.ok': '通过',
      'selfcheck.status.warn': '注意',
      'selfcheck.status.fail': '失败',
      'selfcheck.status.unknown': '未验证',
      'selfcheck.title.kimiVersion': 'Kimi 版本',
      'selfcheck.title.acpInitialize': 'ACP 初始化',
      'selfcheck.title.acpLogin': 'ACP 登录状态',
      'selfcheck.title.kapLogin': 'KAP 登录状态',
      'selfcheck.title.kapUsage': 'KAP 用量',
      'selfcheck.title.settingsDir': '设置目录',
      'selfcheck.title.dshProfile': 'DSH 版本 / profile',
      'label.kap': 'KAP 续接（可选）',
      'label.kap.enabled': '启用 KAP 续接',
      'label.kap.hint': '默认关闭。开启后可在面板中列出本机 Kimi 会话，导入为新的协同线程；首次导入必须成功载入原会话，绝不新建替代会话。',
      'label.kap.status': 'KAP 状态',
      'label.kap.status.disabled': '未启用',
      'label.kap.status.available': '可用（只读列出本机会话）',
      'label.kap.status.unavailable': '不可用',
      'label.kap.sessions': '本机 Kimi 会话',
      'label.kap.select': '选择会话',
      'btn.kap.list': '列出会话',
      'btn.kap.import': '导入为新线程',
      'btn.kap.refresh': '刷新状态',
      'msg.kap.imported': '已导入 KAP 会话（原会话内容已回放）',
      'msg.kap.importedEmpty': '已接入 KAP 会话（该会话没有可回放的历史内容）',
      'label.replay': '导入前的对话回放',
      'label.replay.open': '查看回放',
      'label.replay.close': '收起回放',
      'label.replay.empty': '没有可回放的内容',
      'label.replay.user': '用户',
      'label.replay.assistant': 'Kimi',
      'label.replay.truncated': '回放内容过长，已保留最近的部分',
    }
    const EN = {
      'tab.title': 'Kimi',
      'guide.title': 'Kimi',
      'guide.description': 'Ask Kimi to review plans and verify results',
      'panel.subtitle': 'Kimi Code as side service: hand off, watch, review',
      'conn.live': 'Live',
      'conn.reconnecting': 'Reconnecting',
      'conn.offline': 'Offline',
      'btn.refresh': 'Refresh',
      'btn.newThread': 'New thread',
      'btn.settings': 'Settings',
      'btn.send': 'Send',
      'btn.stop': 'Stop',
      'btn.retry': 'Retry',
      'btn.copy': 'Copy',
      'btn.copied': 'Copied',
      'btn.resend': 'Edit & resend',
      'btn.cancelEdit': 'Cancel',
      'btn.save': 'Save settings',
      'btn.delete': 'Delete thread',
      'btn.refreshUsage': 'Refresh usage',
      'label.usage': 'Kimi quota',
      'label.threads': 'Threads',
      'label.prompt': 'Handed to Kimi',
      'label.result': 'Kimi reply',
      'label.progress': 'Kimi progress',
      'label.thinking': 'Thinking',
      'label.tools': 'Tools',
      'label.permission': 'Kimi needs your approval',
      'label.config': 'Model / thinking / mode',
      'label.title': 'Title',
      'label.source.agent': 'From DSH agent',
      'label.source.panel': 'From you',
      'label.source.user': 'From you',
      'label.background': 'Kimi background update',
      'label.background.hint': 'Output received outside any task',
      'label.empty.noThread': 'No thread yet. Type below to start, or let the DSH agent call kimi_handoff.',
      'label.empty.noTasks': 'No tasks in this thread yet. Type below to start.',
      'label.empty.noSession': 'Open a DSH session first to use the Kimi panel.',
      'label.settings': 'Plugin settings',
      'label.settings.kimiBin': 'kimi executable (blank = auto)',
      'label.settings.defaultCwd': 'Default cwd (blank = DSH session cwd)',
      'label.settings.defaultModel': 'Default model (blank = Kimi config)',
      'label.settings.defaultThinking': 'Default thinking',
      'label.settings.defaultMode': 'Default approval mode',
      'label.settings.idleMinutes': 'Idle recycle minutes (0=never)',
      'label.settings.usagePollSeconds': 'Usage poll seconds (0=manual)',
      'label.mode.default': 'Manual approval (default)',
      'label.mode.plan': 'Plan',
      'label.mode.auto': 'Auto',
      'label.mode.yolo': 'YOLO',
      'label.model.inherit': 'Inherit Kimi config',
      'label.thinking.inherit': 'Inherit Kimi config',
      'label.warning.auto': 'Auto/YOLO reduces Kimi approval prompts. Switch anyway?',
      'label.usage.unavailable': 'Kimi service not connected (never auto-started)',
      'label.usage.5h': '5h',
      'label.usage.7d': '7d',
      'label.usage.month': 'month',
      'label.usage.stale': 'stale',
      'placeholder.composer': 'Message Kimi / add requirements… (Ctrl+Enter to send)',
      'perm.hint': 'Kimi asks for this operation under its own permission rules. Only you can approve or reject.',
      'msg.copied': 'Copied',
      'msg.copyFailed': 'Copy failed',
      'msg.actionFailed': 'Action failed: ',
      'msg.deleted': 'Thread deleted',
      'msg.sent': 'Handed to Kimi',
      'msg.cancelled': 'Stop requested',
      'status.queued': 'Queued',
      'status.running': 'Working',
      'status.waiting_permission': 'Awaiting approval',
      'status.completed': 'Replied',
      'status.failed': 'Failed',
      'status.cancelled': 'Stopped',
      'status.interrupted': 'Interrupted',
      'time.justNow': 'just now',
      'time.seconds': '{n}s',
      'time.minutes': '{n}m {s}s',
      'time.hours': '{n}h {m}m',
      'time.resetSoon': 'Resetting soon',
      'time.resetMinutes': 'Resets in {n}m',
      'time.resetHours': 'Resets in {n}h {m}m',
      'label.usage.pressure': 'Pressure',
      'label.usage.pressure.ample': 'Ample',
      'label.usage.pressure.normal': 'Normal',
      'label.usage.pressure.tight': 'Tight',
      'label.usage.pressure.critical': 'Critical',
      'label.usage.pressure.unknown': 'Unknown',
      'btn.approveOnce': 'Approve once',
      'btn.approveAlways': 'Approve for this session',
      'btn.rejectOnce': 'Reject',
      'btn.rejectAlways': 'Always reject',
      'btn.detail': 'Details',
      'btn.collapse': 'Collapse',
      'btn.expand': 'Show',
      'btn.expandFull': 'Show all',
      'label.permission.defaultTitle': 'Kimi requests an operation',
      'label.tool.input': 'Input',
      'label.tool.output': 'Output',
      'label.tool.locations': 'Locations',
      'label.tool.omitted': ' (older tool details omitted)',
      'label.tool.omittedCount': '{n} older tools omitted',
      'label.truncated': ' (truncated)',
      'label.resendRevision': 'Resend',
      'label.resendRoot': 'Root task',
      'label.attempt': 'Attempt {n}',
      'label.edit.resendHint': 'Creates a new task record; history stays unchanged',
      'label.stopReason': 'Stop reason',
      'label.contextUsage': 'Context',
      'label.config.actual': 'In effect',
      'label.config.pending': 'Pending (applies on next task)',
      'label.config.offline': 'offline',
      'label.config.unknown': 'unknown',
      'label.config.valueDefault': '(default)',
      'label.config.failed': 'Config switch failed',
      'label.config.expected': 'Expected',
      'label.config.rollback': 'Rollback',
      'label.config.rollback.restored': 'Restored the previous effective values',
      'label.config.rollback.failed': 'Rollback failed',
      'label.config.rollback.untouched': 'No effective config was changed',
      'label.config.unknownReason': 'unknown reason',
      'label.acp.connected': 'Kimi session attached',
      'label.acp.disconnected': 'No Kimi session',
      'reviewer.row': 'Reviewer',
      'reviewer.kimi': 'Kimi Code',
      'reviewer.single': 'Single reviewer',
      'reviewer.hint': 'Only the built-in Kimi reviewer exists in this version; more reviewers will come later.',
      'composer.newThread': 'New thread',
      'msg.settingsSaved': 'Settings saved',
      'msg.confirmDelete': 'Delete this collaboration thread and its local task records? (Kimi session files are kept.)',
      'label.selfcheck': 'Diagnostics',
      'btn.selfcheck': 'Run self-check',
      'btn.copyReport': 'Copy report',
      'label.selfcheck.running': 'Running…',
      'label.selfcheck.empty': 'Not run yet',
      'label.selfcheck.checkedAt': 'Checked at',
      'label.selfcheck.failed': 'Self-check request failed: ',
      'selfcheck.status.ok': 'OK',
      'selfcheck.status.warn': 'Warning',
      'selfcheck.status.fail': 'Failed',
      'selfcheck.status.unknown': 'Unverified',
      'selfcheck.title.kimiVersion': 'Kimi version',
      'selfcheck.title.acpInitialize': 'ACP initialize',
      'selfcheck.title.acpLogin': 'ACP login',
      'selfcheck.title.kapLogin': 'KAP login',
      'selfcheck.title.kapUsage': 'KAP usage',
      'selfcheck.title.settingsDir': 'Settings directory',
      'selfcheck.title.dshProfile': 'DSH version / profile',
      'label.kap': 'KAP continuation (optional)',
      'label.kap.enabled': 'Enable KAP continuation',
      'label.kap.hint': 'Off by default. When enabled, list local Kimi sessions and import one as a new collaboration thread; the first import must load the original session, never create a replacement.',
      'label.kap.status': 'KAP status',
      'label.kap.status.disabled': 'Disabled',
      'label.kap.status.available': 'Available (read-only local sessions)',
      'label.kap.status.unavailable': 'Unavailable',
      'label.kap.sessions': 'Local Kimi sessions',
      'label.kap.select': 'Select a session',
      'btn.kap.list': 'List sessions',
      'btn.kap.import': 'Import as new thread',
      'btn.kap.refresh': 'Refresh status',
      'msg.kap.imported': 'KAP session imported (original conversation replayed)',
      'msg.kap.importedEmpty': 'KAP session attached (it has no replayable history)',
      'label.replay': 'Conversation replay (pre-import)',
      'label.replay.open': 'Show replay',
      'label.replay.close': 'Hide replay',
      'label.replay.empty': 'Nothing to replay',
      'label.replay.user': 'User',
      'label.replay.assistant': 'Kimi',
      'label.replay.truncated': 'Replay is too long; only the most recent part is kept.',
    }

    // ---------------------------------------------------------------- helpers
    // Sent by the plugin host only on this browser's SSE stream; required on every
    // state-changing call (approval cards above all) so the model/other processes
    // without a live panel connection can never authorize a Kimi action.
    let panelToken = ''

    function apiGet(path) {
      return fetch(`/kimi/api${path}`, { headers: { accept: 'application/json' }, cache: 'no-store' }).then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok || data.ok === false) {
          const err = new Error(data.error || `HTTP ${res.status}`)
          if (data.details && typeof data.details === 'object') err.details = data.details
          throw err
        }
        return data
      })
    }

    function apiPost(path, body) {
      const headers = { 'content-type': 'application/json', accept: 'application/json' }
      if (panelToken) headers['x-kimi-panel-token'] = panelToken
      return fetch(`/kimi/api${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body || {}),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok || data.ok === false) {
          const err = new Error(data.error || `HTTP ${res.status}`)
          // Structured config failures carry expected/actual/rollback for the panel hint.
          if (data.details && typeof data.details === 'object') err.details = data.details
          throw err
        }
        return data
      })
    }

    function stripState(data) {
      const out = { ...data }
      delete out.ok
      delete out.type
      return out
    }

    function fmtClock(iso) {
      if (!iso) return ''
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return String(iso)
      const p = (n) => String(n).padStart(2, '0')
      return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    }

    function safeStringify(value) {
      try {
        const s = JSON.stringify(value, null, 2)
        return s === undefined ? '' : s
      } catch {
        return String(value)
      }
    }

    function fmtDuration(startIso, endIso, nowMs, tt) {
      if (!startIso) return ''
      const s = Math.max(0, Math.round(((endIso ? Date.parse(endIso) : nowMs) - Date.parse(startIso)) / 1000))
      if (!Number.isFinite(s)) return ''
      if (s < 60) return tt('time.seconds', '{n} 秒').replace('{n}', String(s))
      const m = Math.floor(s / 60)
      const r = s % 60
      if (m < 60) return tt('time.minutes', '{n} 分 {s} 秒').replace('{n}', String(m)).replace('{s}', String(r))
      const hh = Math.floor(m / 60)
      return tt('time.hours', '{n} 小时 {m} 分').replace('{n}', String(hh)).replace('{m}', String(m % 60))
    }

    function fmtReset(iso, tt) {
      if (!iso) return ''
      const t = Date.parse(iso)
      if (!Number.isFinite(t)) return String(iso)
      const diffMs = t - Date.now()
      if (diffMs <= 0) return tt('time.resetSoon', '即将重置')
      const mins = Math.round(diffMs / 60000)
      if (mins < 60) return tt('time.resetMinutes', '{n} 分钟后重置').replace('{n}', String(mins))
      const hrs = Math.floor(mins / 60)
      return tt('time.resetHours', '{n} 小时 {m} 分后重置').replace('{n}', String(hrs)).replace('{m}', String(mins % 60))
    }

    function pct(ratio) {
      if (typeof ratio !== 'number' || Number.isNaN(ratio)) return '?'
      return `${Math.round(ratio * 100)}%`
    }

    function num(v, fallback) {
      const n = Number(v)
      return Number.isFinite(n) ? n : fallback
    }

    function upsertById(list, item, id) {
      const at = list.findIndex((x) => x && x.id === id)
      if (at < 0) return [...list, item]
      const copy = list.slice()
      copy[at] = item
      return copy
    }

    function reduceTaskPatch(tasks, threadId, taskId, patch) {
      return tasks.map((task) => (task.id === taskId ? { ...task, ...patch(task) } : task))
    }

    function copyText(text) {
      const s = String(text == null ? '' : text)
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(s).then(() => true).catch(() => fallbackCopy(s))
      }
      return Promise.resolve(fallbackCopy(s))
    }

    function fallbackCopy(s) {
      try {
        const ta = document.createElement('textarea')
        ta.value = s
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(ta)
        return Boolean(ok)
      } catch {
        return false
      }
    }

    // ---------------------------------------------------------------- CSS
    const CSS = `
.duk-root { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 12px; line-height: 1.5;
  color: var(--dsw-alias-label-primary, #e6e6e6); background: var(--dsw-alias-bg-base, #1b1b1b); }
.duk-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px 6px; border-bottom: 1px solid var(--dsw-alias-border-l1, #333); }
.duk-title { font-weight: 600; font-size: 13px; }
.duk-sub { color: var(--dsw-alias-label-secondary, #999); font-size: 11px; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.duk-btn { border: 1px solid var(--dsw-alias-border-l1, #3a3a3a); background: var(--dsw-alias-bg-layer-2, #262626);
  color: var(--dsw-alias-label-primary, #e6e6e6); border-radius: 6px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
.duk-btn:hover { border-color: var(--dsw-alias-brand-primary, #5b8cff); }
.duk-btn:disabled { opacity: .5; cursor: default; }
.duk-btn.duk-primary { background: var(--dsw-alias-brand-primary, #4f7cff); border-color: transparent; color: #fff; }
.duk-btn.duk-danger { border-color: var(--dsw-alias-state-error-primary, #e55353); color: var(--dsw-alias-state-error-primary, #e55353); }
.duk-btn.duk-warn { border-color: var(--dsw-alias-state-warn-primary, #d99a2b); color: var(--dsw-alias-state-warn-primary, #d9a441); }
.duk-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; background: var(--dsw-alias-state-idle-primary, #777); flex: none; }
.duk-dot.live { background: var(--dsw-alias-state-success-primary, #3fb950); }
.duk-dot.reconnecting { background: var(--dsw-alias-state-warn-primary, #d9a441); }
.duk-dot.running { background: var(--dsw-alias-brand-primary, #5b8cff); }
.duk-dot.waiting_permission { background: var(--dsw-alias-state-warn-primary, #d9a441); }
.duk-dot.completed { background: var(--dsw-alias-state-success-primary, #3fb950); }
.duk-dot.failed { background: var(--dsw-alias-state-error-primary, #e55353); }
.duk-dot.queued { background: var(--dsw-alias-state-idle-primary, #888); }
.duk-dot.cancelled, .duk-dot.interrupted { background: var(--dsw-alias-label-secondary, #999); }
.duk-usage { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; padding: 6px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1, #333); font-size: 11px; }
.duk-usage-win { display: flex; align-items: center; gap: 4px; }
.duk-bar { width: 46px; height: 6px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2, #2a2a2a); overflow: hidden; display: inline-block; }
.duk-bar > i { display: block; height: 100%; background: var(--dsw-alias-brand-primary, #5b8cff); }
.duk-bar.warn > i { background: var(--dsw-alias-state-warn-primary, #d9a441); }
.duk-bar.err > i { background: var(--dsw-alias-state-error-primary, #e55353); }
.duk-muted { color: var(--dsw-alias-label-secondary, #999); }
.duk-threads { display: flex; align-items: center; gap: 6px; padding: 6px 10px; overflow-x: auto; border-bottom: 1px solid var(--dsw-alias-border-l1, #333); }
.duk-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l1, #3a3a3a); cursor: pointer; white-space: nowrap; max-width: 160px; overflow: hidden; text-overflow: ellipsis; font-size: 11px; }
.duk-chip.active { border-color: var(--dsw-alias-brand-primary, #5b8cff); background: var(--dsw-alias-bg-layer-2, #262626); }
.duk-config { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1, #333); }
.duk-reviewers { display: flex; align-items: center; gap: 6px; padding: 4px 10px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.duk-reviewer-tab { background: none; border: none; border-bottom: 2px solid transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; padding: 4px 8px; font-size: 12px; }
.duk-reviewer-tab.active { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
.duk-select, .duk-input, .duk-textarea { background: var(--dsw-alias-bg-layer-2, #242424); color: var(--dsw-alias-label-primary, #e6e6e6);
  border: 1px solid var(--dsw-alias-border-l1, #3a3a3a); border-radius: 6px; font-size: 11px; padding: 3px 6px; font-family: inherit; }
.duk-select { max-width: 130px; }
.duk-textarea { width: 100%; box-sizing: border-box; resize: vertical; min-height: 52px; line-height: 1.5; }
.duk-input { width: 100%; box-sizing: border-box; }
.duk-list { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
.duk-card { border: 1px solid var(--dsw-alias-border-l1, #333); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #202020); padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.duk-card.permission { border-color: var(--dsw-alias-state-warn-primary, #d9a441); }
.duk-card-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.duk-card-title { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.duk-pill { font-size: 10px; padding: 1px 6px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #2b2b2b); border: 1px solid var(--dsw-alias-border-l1, #3a3a3a); white-space: nowrap; }
.duk-pill.running { border-color: var(--dsw-alias-brand-primary, #5b8cff); }
.duk-pill.waiting_permission { border-color: var(--dsw-alias-state-warn-primary, #d9a441); color: var(--dsw-alias-state-warn-primary, #d9a441); }
.duk-pill.completed { border-color: var(--dsw-alias-state-success-primary, #3fb950); }
.duk-pill.failed { border-color: var(--dsw-alias-state-error-primary, #e55353); color: var(--dsw-alias-state-error-primary, #e55353); }
.duk-section-label { font-size: 10px; text-transform: uppercase; letter-spacing: .04em; color: var(--dsw-alias-label-secondary, #999); display: flex; align-items: center; gap: 6px; }
.duk-pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 12px; background: var(--dsw-alias-bg-base, #161616); border: 1px solid var(--dsw-alias-border-l1, #2e2e2e); border-radius: 6px; padding: 6px 8px; max-height: 260px; overflow: auto; }
.duk-pre.clamp { max-height: 76px; overflow: hidden; }
.duk-pre.result { max-height: 420px; }
.duk-pre.perm-json { max-height: 140px; font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
.duk-linkbtn { background: none; border: none; color: var(--dsw-alias-brand-primary, #5b8cff); cursor: pointer; font-size: 11px; padding: 0; }
.duk-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.duk-spacer { flex: 1; }
.duk-tools { display: flex; flex-direction: column; gap: 3px; }
.duk-tool { display: flex; align-items: center; gap: 6px; font-size: 11px; }
.duk-tool-status { font-size: 10px; color: var(--dsw-alias-label-secondary); }
.duk-tool-wrap { display: flex; flex-direction: column; gap: 3px; }
.duk-tool-head { display: flex; align-items: center; gap: 6px; font-size: 11px; }
.duk-tool-detail { margin: 0; padding: 6px 8px; font-size: 11px; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto; }
.duk-config-hint { font-size: 11px; color: var(--dsw-alias-label-secondary); padding: 4px 8px; border-radius: 6px; background: transparent; border: 1px solid var(--dsw-alias-border-l1); white-space: pre-wrap; }
.duk-config-hint.err { color: var(--dsw-alias-state-error-primary); border-left: 3px solid var(--dsw-alias-state-error-primary); background: transparent; }
.duk-tool-omit { font-size: 11px; flex: 0 0 auto; }
.duk-tag { font-size: 10px; padding: 1px 5px; border-radius: 999px; border: 1px solid currentColor; opacity: 0.85; }
.duk-perm-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.duk-error { color: var(--dsw-alias-state-error-primary, #e55353); white-space: pre-wrap; word-break: break-word; font-size: 11px; }
.duk-composer { border-top: 1px solid var(--dsw-alias-border-l1, #333); padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.duk-toast { position: sticky; bottom: 0; margin: 0 10px 6px; padding: 4px 8px; border-radius: 6px; font-size: 11px;
  background: var(--dsw-alias-bg-layer-2, #262626); border: 1px solid var(--dsw-alias-border-l1, #3a3a3a); }
.duk-toast.err { border-color: var(--dsw-alias-state-error-primary, #e55353); color: var(--dsw-alias-state-error-primary, #e55353); }
.duk-settings { border-bottom: 1px solid var(--dsw-alias-border-l1, #333); padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; background: var(--dsw-alias-bg-layer-1, #1f1f1f); }
.duk-selfcheck { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px; margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
.duk-selfcheck-list { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow: auto; }
.duk-selfcheck-item { display: flex; gap: 6px; align-items: flex-start; }
.duk-sc-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 4px; flex: none; background: var(--dsw-alias-label-secondary); }
.duk-sc-dot.ok { background: var(--dsw-alias-state-success-primary); }
.duk-sc-dot.warn { background: var(--dsw-alias-state-warn-primary); }
.duk-sc-dot.fail { background: var(--dsw-alias-state-error-primary); }
.duk-sc-dot.unknown { background: var(--dsw-alias-label-secondary); }
.duk-sc-body { min-width: 0; flex: 1; }
.duk-sc-title { font-weight: 600; }
.duk-sc-summary { color: var(--dsw-alias-label-secondary); word-break: break-word; }
.duk-sc-detail { color: var(--dsw-alias-label-secondary); font-size: 11px; word-break: break-word; }
.duk-kap { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px; margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
.duk-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
.duk-kap-status { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.duk-kap-list { display: flex; flex-direction: column; gap: 4px; max-height: 180px; overflow: auto; }
.duk-kap-item { display: flex; gap: 6px; align-items: center; font-size: 12px; }
.duk-replay { border-top: 1px solid var(--dsw-alias-border-l1); margin-top: 6px; padding-top: 6px; }
.duk-replay-list { max-height: 240px; overflow: auto; display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
.duk-replay-item { font-size: 11px; white-space: pre-wrap; word-break: break-word; }
.duk-field { display: flex; flex-direction: column; gap: 2px; }
.duk-field > label { font-size: 10px; color: var(--dsw-alias-label-secondary, #999); }
.duk-empty { color: var(--dsw-alias-label-secondary, #999); padding: 14px 4px; text-align: center; font-size: 12px; }
.duk-edit { display: flex; flex-direction: column; gap: 4px; }
`

    // ---------------------------------------------------------------- small components
    function Dot(props) {
      return h('span', { className: `duk-dot ${props.status || ''}`, title: props.title || '' })
    }

    function UsageStrip(props) {
      const { usage, tt, onRefresh, busy } = props
      const u = usage || {}
      const windows = Array.isArray(u.windows) ? u.windows : []
      const items = windows.map((w, i) => {
        const ratio = typeof w.usedRatio === 'number' ? w.usedRatio : 0
        const cls = ratio >= 0.9 ? 'err' : ratio >= 0.7 ? 'warn' : ''
        const nameKey = `label.usage.${w.label || w.key || 'window'}`
        return h('span', { key: `${w.key || w.label || i}`, className: 'duk-usage-win', title: w.resetAt ? fmtReset(w.resetAt, tt) : '' },
          h('span', null, tt(nameKey, w.label || w.key || '')),
          h('span', { className: `duk-bar ${cls}` }, h('i', { style: { width: `${Math.min(100, Math.round(ratio * 100))}%` } })),
          h('span', null, pct(w.usedRatio)),
        )
      })
      return h('div', { className: 'duk-usage' },
        h('span', { className: 'duk-section-label' }, tt('label.usage', 'Kimi 额度')),
        u.available === false
          ? h('span', { className: 'duk-muted', title: u.reason || '' }, tt('label.usage.unavailable', '未连接'), u.stale ? ` · ${tt('label.usage.stale', '旧数据')}` : '')
          : items,
        u.available !== false && u.pressure
          ? h('span', { className: 'duk-muted', title: u.suggestion || '' },
              tt('label.usage.pressure', '压力'), ' ', tt(`label.usage.pressure.${u.pressure || 'unknown'}`, tt('label.usage.pressure.unknown', '未知')))
          : null,
        u.available !== false && u.windows && u.windows.length
          ? h('span', { className: 'duk-muted', title: u.fetchedAt || '' },
              u.windows.map((w) => (w.resetAt ? `${w.label || w.key} ${fmtReset(w.resetAt, tt)}` : '')).filter(Boolean).slice(0, 2).join(' · '))
          : null,
        u.account
          ? h('span', { className: 'duk-muted' }, [u.account.nickname, u.account.levelName || u.account.level].filter(Boolean).join(' / '))
          : null,
        h('span', { className: 'duk-spacer' }),
        h('button', { className: 'duk-btn', disabled: Boolean(busy), onClick: onRefresh, title: tt('btn.refreshUsage') }, tt('btn.refreshUsage', '刷新')),
      )
    }

    function PermissionBlock(props) {
      const { permission, tt, busy, onResolve } = props
      if (!permission) return null
      const options = Array.isArray(permission.options) ? permission.options : []
      const kindLabel = (kind) => {
        if (kind === 'allow_once') return tt('btn.approveOnce', '允许一次')
        if (kind === 'allow_always') return tt('btn.approveAlways', '总是允许')
        if (kind === 'reject_once') return tt('btn.rejectOnce', '拒绝')
        if (kind === 'reject_always') return tt('btn.rejectAlways', '总是拒绝')
        return kind || '?'
      }
      const classOf = (kind) => (kind && kind.indexOf('allow') === 0 ? (kind === 'allow_once' ? 'duk-primary' : '') : 'duk-danger')
      let rawInput = ''
      try {
        if (permission.rawInput !== undefined && permission.rawInput !== null) {
          rawInput = typeof permission.rawInput === 'string' ? permission.rawInput : JSON.stringify(permission.rawInput, null, 2)
        }
      } catch {
        rawInput = ''
      }
      return h('div', { className: 'duk-card permission' },
        h('div', { className: 'duk-card-head' },
          h('span', { style: { fontSize: '14px' } }, '⚠'),
          h('span', { className: 'duk-card-title' }, tt('label.permission', 'Kimi 需要你的授权')),
          h('span', { className: 'duk-pill waiting_permission' }, permission.kind || 'permission'),
        ),
        h('div', null, h('div', { style: { fontWeight: 600 } }, permission.title || tt('label.permission.defaultTitle', 'Kimi 请求执行操作'))),
        permission.contentText ? h('pre', { className: 'duk-pre' }, permission.contentText) : null,
        rawInput ? h('details', null, h('summary', { className: 'duk-muted' }, 'rawInput'), h('pre', { className: 'duk-pre perm-json' }, rawInput)) : null,
        Array.isArray(permission.locations) && permission.locations.length
          ? h('div', { className: 'duk-muted' }, permission.locations.map((l) => (l && l.path ? l.path : JSON.stringify(l))).join(' · '))
          : null,
        h('div', { className: 'duk-muted' }, tt('perm.hint', '这是 Kimi 按它自己的权限规则发起的操作请求，只有你能批准或拒绝。')),
        h('div', { className: 'duk-perm-actions' },
          options.map((opt) => h('button', {
            key: opt.optionId,
            className: `duk-btn ${classOf(opt.kind)}`,
            disabled: Boolean(busy),
            onClick: () => onResolve(permission.id, opt.optionId),
            title: opt.kind,
          }, opt.name || kindLabel(opt.kind))),
        ),
      )
    }

    /** One tool call row with an expandable input/output/location detail (v0.4.1 rich trace). */
    function ToolRow(props) {
      const { tool, tt, onCopy } = props
      const [open, setOpen] = useState(false)
      const input = tool.rawInputText || (tool.rawInput !== undefined && tool.rawInput !== null ? safeStringify(tool.rawInput) : '')
      const output = tool.contentText || ''
      const locations = Array.isArray(tool.locations)
        ? tool.locations.map((l) => (l && (l.path || l.uri) ? (l.path || l.uri) : '')).filter(Boolean)
        : []
      const parts = []
      if (input) parts.push(`${tt('label.tool.input', '输入')}${tool.rawInputTruncated ? tt('label.truncated', '（已截断）') : ''}\n${input}`)
      if (output) parts.push(`${tt('label.tool.output', '输出')}${tool.truncated ? tt('label.truncated', '（已截断）') : ''}\n${output}`)
      if (locations.length) parts.push(`${tt('label.tool.locations', '位置')}\n${locations.join('\n')}`)
      const detail = parts.join('\n\n')
      const hasDetail = Boolean(detail)
      // The budget marker is structure-only (no user-visible text stored server-side); its
      // label is rendered here in the current locale (Kimi review D1/S3).
      const isOmittedMarker = tool.kind === 'omitted' || tool.omitted === true
      const markerLabel = isOmittedMarker
        ? tt('label.tool.omittedCount', '已省略 {n} 个较早工具').replace('{n}', String(Number(tool.omittedCount) || 0))
        : ''
      const rowLabel = isOmittedMarker ? markerLabel : (tool.title || tool.kind || 'tool')
      // When the budget evicted this tool's payload there is no detail to expand, but the
      // row must still say why it looks empty (Kimi review S3).
      const omitHint = !isOmittedMarker && !hasDetail && tool.omittedDetail
        ? tt('label.tool.omitted', '（较旧工具详情已省略）')
        : (!isOmittedMarker && !hasDetail && tool.truncated ? tt('label.truncated', '（已截断）') : '')
      const status = tool.status || ''
      return h('div', { className: 'duk-tool-wrap' },
        h('div', { className: 'duk-tool-head' },
          h(Dot, { status: status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : status === 'in_progress' ? 'running' : 'queued' }),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 } }, rowLabel),
          omitHint ? h('span', { className: 'duk-muted duk-tool-omit' }, omitHint) : null,
          status ? h('span', { className: 'duk-tool-status' }, status) : null,
          hasDetail ? h('button', { className: 'duk-linkbtn', onClick: () => setOpen((v) => !v) }, open ? tt('btn.collapse', '收起') : tt('btn.detail', '详情')) : null,
          hasDetail ? h('button', { className: 'duk-linkbtn', onClick: () => onCopy(detail) }, tt('btn.copy', '复制')) : null,
        ),
        open && hasDetail ? h('pre', { className: 'duk-pre duk-tool-detail' }, detail) : null,
      )
    }

    function TaskCard(props) {
      const { task, now, tt, busy, copiedId, onCancel, onRetry, onResend, onResolvePermission, onCopy } = props
      const [openPrompt, setOpenPrompt] = useState(false)
      const [openTools, setOpenTools] = useState(false)
      const [openThinking, setOpenThinking] = useState(false)
      const [edit, setEdit] = useState(null)
      const status = task.status || 'queued'
      const active = Boolean(ACTIVE[status])
      const resultText = task.resultText || ''
      const thinkingText = task.thinkingText || ''
      const tools = Array.isArray(task.tools) ? task.tools : []
      const prompt = task.prompt || ''
      const longPrompt = prompt.length > 420 || prompt.indexOf('\n') >= 0
      const sourceLabel = task.source === 'agent' ? tt('label.source.agent', 'DSH 交办') : tt('label.source.panel', '你交办')

      return h('div', { className: `duk-card ${status === 'waiting_permission' ? 'permission' : ''}`, 'data-task-id': task.id },
        h('div', { className: 'duk-card-head' },
          h(Dot, { status }),
          h('span', { className: 'duk-card-title', title: task.title || '' }, `#${task.seq} ${task.title || ''}`),
          h('span', { className: `duk-pill ${status}` }, tt(`status.${status}`, status)),
          task.revision > 1 ? h('span', { className: 'duk-muted duk-tag', title: `${tt('label.resendRoot', '原任务')} ${task.rootTaskId || ''}` }, `${tt('label.resendRevision', '重发')} v${task.revision}`) : null,
          task.attempt > 1 ? h('span', { className: 'duk-muted duk-tag' }, tt('label.attempt', '第 {n} 次执行').replace('{n}', String(task.attempt))) : null,
          active && task.startedAt ? h('span', { className: 'duk-muted' }, fmtDuration(task.startedAt, task.endedAt, now, tt)) : null,
          task.endedAt ? h('span', { className: 'duk-muted', title: task.endedAt }, fmtClock(task.endedAt)) : null,
          h('span', { className: 'duk-muted' }, sourceLabel),
        ),

        // handed-off prompt
        h('div', { className: 'duk-section-label' },
          h('span', null, tt('label.prompt', '交给 Kimi 的内容')),
          h('span', { className: 'duk-spacer' }),
          longPrompt ? h('button', { className: 'duk-linkbtn', onClick: () => setOpenPrompt((v) => !v) }, openPrompt ? tt('btn.collapse', '收起') : tt('btn.expandFull', '展开全文')) : null,
          h('button', { className: 'duk-linkbtn', onClick: () => onCopy(prompt) }, tt('btn.copy', '复制')),
          h('button', { className: 'duk-linkbtn', onClick: () => setEdit({ prompt, title: task.title || '' }), disabled: Boolean(busy) }, tt('btn.resend', '编辑重发')),
        ),
        edit
          ? h('div', { className: 'duk-edit' },
              h('input', { className: 'duk-input', value: edit.title, placeholder: tt('label.title', '标题'), onChange: (e) => setEdit({ ...edit, title: e.target.value }) }),
              h('textarea', { className: 'duk-textarea', value: edit.prompt, onChange: (e) => setEdit({ ...edit, prompt: e.target.value }), rows: 5 }),
              h('div', { className: 'duk-row' },
                h('button', { className: 'duk-btn duk-primary', disabled: Boolean(busy) || !edit.prompt.trim(), onClick: () => { onResend(task.id, { prompt: edit.prompt, title: edit.title }); setEdit(null) } }, tt('btn.resend', '发送')),
                h('button', { className: 'duk-btn', onClick: () => setEdit(null) }, tt('btn.cancelEdit', '取消')),
                h('span', { className: 'duk-muted' }, tt('label.edit.resendHint', '发送后生成新的任务记录，不修改历史')),
              ),
            )
          : h('pre', { className: `duk-pre ${longPrompt && !openPrompt ? 'clamp' : ''}` }, prompt),

        // permission
        status === 'waiting_permission' ? h(PermissionBlock, { permission: task.permission, tt, busy, onResolve: onResolvePermission }) : null,

        // thinking
        thinkingText
          ? h('div', null,
              h('div', { className: 'duk-section-label' },
                h('span', null, tt('label.thinking', '思考')),
                h('span', { className: 'duk-spacer' }),
                h('button', { className: 'duk-linkbtn', onClick: () => setOpenThinking((v) => !v) }, openThinking ? tt('btn.collapse', '收起') : tt('btn.expand', '展开')),
              ),
              openThinking ? h('pre', { className: 'duk-pre' }, thinkingText) : null,
            )
          : null,

        // tools
        tools.length
          ? h('div', null,
              h('div', { className: 'duk-section-label' },
                h('span', null, `${tt('label.tools', '工具调用')} (${tools.length})`),
                h('span', { className: 'duk-spacer' }),
                h('button', { className: 'duk-linkbtn', onClick: () => setOpenTools((v) => !v) }, openTools ? tt('btn.collapse', '收起') : tt('btn.expand', '展开')),
              ),
              openTools
                ? h('div', { className: 'duk-tools' },
                    tools.map((tool, i) => h(ToolRow, { key: tool.toolCallId || i, tool, tt, onCopy })),
                  )
                : null,
            )
          : null,

        // result
        resultText
          ? h('div', null,
              h('div', { className: 'duk-section-label' },
                h('span', null, tt('label.result', 'Kimi 返回')),
                h('span', { className: 'duk-spacer' }),
                h('button', { className: 'duk-linkbtn', onClick: () => onCopy(resultText) }, copiedId === task.id ? tt('btn.copied', '已复制') : tt('btn.copy', '复制')),
              ),
              h('pre', { className: 'duk-pre result' }, resultText),
            )
          : null,

        task.error ? h('div', { className: 'duk-error' }, task.error) : null,
        task.stopReason && !task.error && status !== 'completed' ? h('div', { className: 'duk-muted' }, `${tt('label.stopReason', '结束原因')}: ${task.stopReason}`) : null,

        // actions
        h('div', { className: 'duk-row' },
          active
            ? h('button', { className: 'duk-btn duk-danger', disabled: Boolean(busy), onClick: () => onCancel(task.id) }, tt('btn.stop', '停止'))
            : null,
          status === 'failed' || status === 'cancelled' || status === 'interrupted'
            ? h('button', { className: 'duk-btn', disabled: Boolean(busy), onClick: () => onRetry(task.id) }, tt('btn.retry', '重试'))
            : null,
          task.usage && task.usage.size
            ? h('span', { className: 'duk-muted' }, `${tt('label.contextUsage', '上下文')} ${Math.round((task.usage.used / task.usage.size) * 100)}%`)
            : null,
        ),
      )
    }

    // ---------------------------------------------------------------- panel
    function KimiPanel(props) {
      const { sessionId, t, useTabInfo } = props
      const tr = typeof t === 'function' ? t : (key) => key
      const tt = useCallback((key, fb) => {
        const v = tr(key)
        return v && v !== key ? v : (fb !== undefined ? fb : key)
      }, [tr])
      const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null
      const paramSid = tabInfo && tabInfo.tab && tabInfo.tab.navigation && tabInfo.tab.navigation.params
        ? tabInfo.tab.navigation.params.sessionId : undefined
      const paramTaskId = tabInfo && tabInfo.tab && tabInfo.tab.navigation && tabInfo.tab.navigation.params
        ? tabInfo.tab.navigation.params.taskId : undefined
      const sid = sessionId || paramSid || ''

      const [snap, setSnapState] = useState(null)
      const snapRef = useRef(null)
      const sidRef = useRef(sid)
      sidRef.current = sid
      const setSnap = useCallback((next) => { snapRef.current = next; setSnapState(next) }, [])
      const [conn, setConn] = useState('reconnecting')
      const [toast, setToast] = useState(null)
      const [busy, setBusy] = useState('')
      const [now, setNow] = useState(Date.now())
      const [showSettings, setShowSettings] = useState(false)
      const [draft, setDraft] = useState('')
      const [copiedId, setCopiedId] = useState(null)
      const [settingsDraft, setSettingsDraft] = useState(null)
      const [configHint, setConfigHint] = useState(null)
      const [activeReviewer, setActiveReviewer] = useState('kimi')
      const [scReport, setScReport] = useState(null)
      const [scRunning, setScRunning] = useState(false)
      const [scError, setScError] = useState(null)
      const [kapStatus, setKapStatus] = useState(null)
      const [kapSessions, setKapSessions] = useState([])
      const [kapChoice, setKapChoice] = useState('')
      const [kapError, setKapError] = useState(null)
      const [kapBusy, setKapBusy] = useState('')
      const [replayOpen, setReplayOpen] = useState(null)
      const [replayData, setReplayData] = useState(null)
      const [replayLoading, setReplayLoading] = useState('')
      const listRef = useRef(null)
      const stickRef = useRef(true)
      const toastTimer = useRef(null)

      const flash = useCallback((text, isErr) => {
        setToast({ text: String(text), err: Boolean(isErr) })
        if (toastTimer.current) clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => { toastTimer.current = null; setToast(null) }, isErr ? 7000 : 3500)
      }, [])

      // ---- data loading & SSE ----
      const load = useCallback(async () => {
        if (!sid) return
        const want = sid
        try {
          const data = await apiGet(`/state?sessionId=${encodeURIComponent(want)}`)
          // Session switched while this request was in flight: never let an older
          // session's state overwrite the panel that is now showing another session.
          if (sidRef.current !== want) return
          setSnap(stripState(data))
        } catch (err) {
          if (sidRef.current !== want) return
          flash(`${tt('msg.actionFailed', '操作失败：')}${err && err.message ? err.message : err}`, true)
        }
      }, [sid, setSnap, flash, tt])

      const handleEvent = useCallback((msg) => {
        const cur = snapRef.current
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'panel-token') {
          panelToken = typeof msg.token === 'string' ? msg.token : ''
          return
        }
        if (msg.type === 'usage') { if (cur) setSnap({ ...cur, usage: msg.usage }); return }
        if (msg.type === 'settings') { if (cur) setSnap({ ...cur, settings: msg.settings }); return }
        if (msg.type === 'state') { if (!msg.dshSessionId || msg.dshSessionId === sid) setSnap(stripState(msg)); return }
        if (msg.dshSessionId && sid && msg.dshSessionId !== sid) return
        if (!cur) return
        switch (msg.type) {
          case 'task': {
            if (!cur.thread || cur.thread.id !== msg.threadId) { load(); return }
            const tasks = upsertById(cur.thread.tasks || [], msg.task, msg.task && msg.task.id)
            setSnap({ ...cur, thread: { ...cur.thread, tasks } })
            return
          }
          case 'delta': {
            if (!cur.thread || cur.thread.id !== msg.threadId) return
            const tasks = reduceTaskPatch(cur.thread.tasks || [], msg.threadId, msg.taskId, (task) => (
              msg.kind === 'thinking'
                ? { thinkingText: (task.thinkingText || '') + (msg.text || '') }
                : { resultText: (task.resultText || '') + (msg.text || '') }
            ))
            setSnap({ ...cur, thread: { ...cur.thread, tasks } })
            return
          }
          case 'tool': {
            if (!cur.thread || cur.thread.id !== msg.threadId) return
            const tasks = reduceTaskPatch(cur.thread.tasks || [], msg.threadId, msg.taskId, (task) => {
              const tools = Array.isArray(task.tools) ? task.tools.slice() : []
              const at = tools.findIndex((x) => x.toolCallId === msg.tool.toolCallId)
              if (at >= 0) tools[at] = msg.tool
              else tools.push(msg.tool)
              return { tools }
            })
            setSnap({ ...cur, thread: { ...cur.thread, tasks } })
            return
          }
          case 'tools': {
            // Budget eviction changed older entries as well; replace the whole list
            // instead of leaving previously-rendered detail behind (Kimi review S3).
            if (!cur.thread || cur.thread.id !== msg.threadId) return
            const tasks = reduceTaskPatch(cur.thread.tasks || [], msg.threadId, msg.taskId, () => ({ tools: Array.isArray(msg.tools) ? msg.tools : [] }))
            setSnap({ ...cur, thread: { ...cur.thread, tasks } })
            return
          }
          case 'plan': {
            if (!cur.thread || cur.thread.id !== msg.threadId) return
            const tasks = reduceTaskPatch(cur.thread.tasks || [], msg.threadId, msg.taskId, () => ({ plan: msg.plan }))
            setSnap({ ...cur, thread: { ...cur.thread, tasks } })
            return
          }
          case 'task-usage': {
            if (!cur.thread || cur.thread.id !== msg.threadId) return
            const tasks = reduceTaskPatch(cur.thread.tasks || [], msg.threadId, msg.taskId, () => ({ usage: msg.usage }))
            setSnap({ ...cur, thread: { ...cur.thread, tasks } })
            return
          }
          case 'threads': {
            const activeChanged = cur.activeThreadId !== msg.activeThreadId
            setSnap({ ...cur, threads: msg.threads || [], activeThreadId: msg.activeThreadId })
            if (activeChanged) load()
            return
          }
          case 'thread': {
            const threads = upsertById(cur.threads || [], msg.thread, msg.thread && msg.thread.id)
            let thread = cur.thread
            if (thread && msg.thread && thread.id === msg.thread.id) thread = { ...thread, ...msg.thread, tasks: thread.tasks }
            setSnap({ ...cur, threads, thread })
            return
          }
          case 'thread-deleted': {
            if (cur.activeThreadId === msg.threadId || (cur.thread && cur.thread.id === msg.threadId)) load()
            else setSnap({ ...cur, threads: (cur.threads || []).filter((x) => x.id !== msg.threadId) })
            return
          }
          case 'notice': {
            if (msg.text) flash(msg.text, msg.level === 'error' || msg.level === 'warn')
            return
          }
          default:
            return
        }
      }, [sid, setSnap, load, flash])

      useEffect(() => {
        if (!sid) return undefined
        let disposed = false
        let es = null
        let reconnectTimer = null
        setConn('reconnecting')
        setSnap(null)
        load()
        const connect = () => {
          if (disposed) return
          // A token is per SSE connection and per session: every new connection (manual
          // reconnect timer included) drops the previous token until the stream sends a new one.
          panelToken = ''
          try {
            es = new EventSource(`/kimi/api/events?sessionId=${encodeURIComponent(sid)}`)
          } catch {
            setConn('offline')
            return
          }
          es.onopen = () => { if (!disposed) setConn('live') }
          es.onerror = () => {
            if (disposed) return
            // Browser-native EventSource reconnects by itself (it does not call connect()),
            // so drop the token here too: a stale token must never be sent on a dead stream.
            panelToken = ''
            setConn('reconnecting')
          }
          es.onmessage = (ev) => {
            if (disposed) return
            let msg
            try { msg = JSON.parse(ev.data) } catch { return }
            handleEvent(msg)
          }
        }
        connect()
        // EventSource reconnects by itself; if it got closed for good, retry on a timer.
        reconnectTimer = setInterval(() => {
          if (disposed) return
          if (!es || es.readyState === 2) {
            if (es) { try { es.close() } catch { /* ignore */ } }
            connect()
          }
        }, 4000)
        return () => {
          disposed = true
          if (reconnectTimer) clearInterval(reconnectTimer)
          if (es) { try { es.close() } catch { /* ignore */ } }
        }
      }, [sid, load, handleEvent])

      // tick clock while any task is active
      const anyActive = useMemo(() => {
        const tasks = snap && snap.thread && Array.isArray(snap.thread.tasks) ? snap.thread.tasks : []
        return tasks.some((task) => ACTIVE[task.status])
      }, [snap])
      useEffect(() => {
        if (!anyActive) return undefined
        const id = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(id)
      }, [anyActive])

      // keep latest task in view unless user scrolled up
      const taskCount = snap && snap.thread && Array.isArray(snap.thread.tasks) ? snap.thread.tasks.length : 0
      const lastTaskId = snap && snap.thread && snap.thread.tasks && snap.thread.tasks.length
        ? snap.thread.tasks[snap.thread.tasks.length - 1].id : ''
      useEffect(() => {
        const el = listRef.current
        if (el && stickRef.current) el.scrollTop = el.scrollHeight
      }, [taskCount, lastTaskId])

      const onListScroll = useCallback(() => {
        const el = listRef.current
        if (!el) return
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }, [])

      // Auto-open focuses the task that started the turn; once focused, the user's own
      // scrolling (and new tasks) behave normally.
      const focusedTaskRef = useRef('')
      useEffect(() => {
        if (!paramTaskId) return
        const key = `${sid}:${paramTaskId}`
        if (focusedTaskRef.current === key) return
        const el = listRef.current
        if (!el || typeof el.querySelectorAll !== 'function') return
        let node = null
        for (const candidate of el.querySelectorAll('[data-task-id]')) {
          if (candidate.getAttribute('data-task-id') === String(paramTaskId)) { node = candidate; break }
        }
        if (!node) return
        focusedTaskRef.current = key
        stickRef.current = false
        if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center' })
      }, [paramTaskId, sid, taskCount, lastTaskId])

      // cleanup toast timer
      useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current) }, [])

      // Refresh the optional KAP status whenever the settings drawer opens; the status is
      // display-only and this request never imports or prompts anything by itself.
      useEffect(() => {
        if (!showSettings) return undefined
        let alive = true
        apiGet(`/kap/status?sessionId=${encodeURIComponent(sid)}`)
          .then((data) => { if (alive) setKapStatus(data && data.kap ? data.kap : null) })
          .catch((err) => { if (alive) setKapError(err && err.message ? err.message : String(err)) })
        return () => { alive = false }
      }, [showSettings, sid])

      const run = useCallback(async (label, fn) => {
        if (busy) return
        setBusy(label)
        try {
          await fn()
        } catch (err) {
          flash(`${tt('msg.actionFailed', '操作失败：')}${err && err.message ? err.message : err}`, true)
        } finally {
          setBusy('')
        }
      }, [busy, flash, tt])

      // ---- actions ----
      const activeThread = snap && snap.thread ? snap.thread : null
      const threads = snap && Array.isArray(snap.threads) ? snap.threads : []
      const tasks = activeThread && Array.isArray(activeThread.tasks) ? activeThread.tasks : []
      const settings = (snap && snap.settings) || {}
      const modes = snap && Array.isArray(snap.modes) && snap.modes.length ? snap.modes : ['default', 'plan', 'auto', 'yolo']
      const thinkingLevels = snap && Array.isArray(snap.thinkingLevels) && snap.thinkingLevels.length ? snap.thinkingLevels : ['low', 'high', 'max']

      // Every request's response belongs to the session that started it: if the user switched
      // DSH sessions while the request was in flight, drop the stale state instead of
      // overwriting the now-visible panel.
      const applyStateResponse = useCallback((data, fromSid) => {
        if (fromSid !== sidRef.current) return
        if (data && data.state) setSnap(stripState(data.state))
        else if (data && data.type === 'state') setSnap(stripState(data))
      }, [setSnap])

      const doCreateThread = useCallback(() => run('thread', async () => {
        const data = await apiPost('/threads', { sessionId: sid })
        applyStateResponse(data, sid)
      }), [run, sid, applyStateResponse])

      const doSelectThread = useCallback((id) => run('thread', async () => {
        setConfigHint(null)
        const data = await apiPost(`/threads/${encodeURIComponent(id)}/select`, { sessionId: sid })
        applyStateResponse(data, sid)
      }), [run, sid, applyStateResponse])

      const doDeleteThread = useCallback((id) => {
        if (typeof window !== 'undefined' && !window.confirm(tt('msg.confirmDelete', '删除该协同线程及其本地任务记录？（不会删除 Kimi 自己的会话文件）'))) return
        run('thread', async () => {
          const data = await apiPost(`/threads/${encodeURIComponent(id)}/delete`, { sessionId: sid })
          applyStateResponse(data, sid)
          flash(tt('msg.deleted', '线程已删除'))
        })
      }, [run, sid, applyStateResponse, flash, tt])

      const doConfig = useCallback((patch) => run('config', async () => {
        if (!activeThread) return
        setConfigHint(null)
        try {
          const data = await apiPost(`/threads/${encodeURIComponent(activeThread.id)}/config`, { sessionId: sid, ...patch })
          applyStateResponse(data, sid)
        } catch (err) {
          const d = err && err.details
          if (d && d.kind === 'config') {
            const def = tt('label.config.valueDefault', '（默认）')
            const unk = tt('label.config.unknown', '未知')
            const fmt = (v) => `model=${(v && v.model) || def}, thinking=${(v && v.thinking) || def}, mode=${(v && v.mode) || unk}`
            const rollback = d.rollback
              ? (d.rollback.attempted
                  ? (d.rollback.ok
                      ? tt('label.config.rollback.restored', '已恢复到切换前的实际值')
                      : `${tt('label.config.rollback.failed', '恢复失败')}: ${d.rollback.error || tt('label.config.unknownReason', '未知原因')}`)
                  : tt('label.config.rollback.untouched', '未改动任何实际配置'))
              : ''
            setConfigHint({ err: true, text: `${tt('label.config.failed', '切换失败')}: ${err.message}\n${tt('label.config.expected', '期望')}: ${fmt(d.expected)}\n${tt('label.config.actual', '实际')}: ${fmt(d.actual)}\n${tt('label.config.rollback', '回滚')}: ${rollback}` })
          } else {
            setConfigHint({ err: true, text: `${tt('label.config.failed', '切换失败')}: ${err && err.message ? err.message : err}` })
          }
          throw err
        }
      }), [run, activeThread, sid, applyStateResponse, tt])

      const doSend = useCallback(() => {
        const prompt = draft.trim()
        if (!prompt) return
        run('send', async () => {
          const body = { sessionId: sid, prompt, kind: activeThread ? 'followup' : 'handoff', source: 'panel' }
          const data = await apiPost('/tasks', body)
          if (sid !== sidRef.current) return
          setDraft('')
          stickRef.current = true
          applyStateResponse(data, sid)
          flash(tt('msg.sent', '已交给 Kimi'))
        })
      }, [draft, run, sid, activeThread, applyStateResponse, flash, tt])

      const doCancel = useCallback((taskId) => run('cancel', async () => {
        const data = await apiPost(`/tasks/${encodeURIComponent(taskId)}/cancel`, { sessionId: sid })
        applyStateResponse(data, sid)
        flash(tt('msg.cancelled', '已请求停止'))
      }), [run, sid, applyStateResponse, flash, tt])

      const doRetry = useCallback((taskId) => run('retry', async () => {
        const data = await apiPost(`/tasks/${encodeURIComponent(taskId)}/retry`, { sessionId: sid })
        applyStateResponse(data, sid)
      }), [run, sid, applyStateResponse])

      const doResend = useCallback((taskId, payload) => run('resend', async () => {
        const data = await apiPost(`/tasks/${encodeURIComponent(taskId)}/resend`, { sessionId: sid, ...payload })
        applyStateResponse(data, sid)
        flash(tt('msg.sent', '已交给 Kimi'))
      }), [run, sid, applyStateResponse, flash, tt])

      const doResolvePermission = useCallback((permissionId, optionId) => run('perm', async () => {
        const data = await apiPost(`/permissions/${encodeURIComponent(permissionId)}/resolve`, { sessionId: sid, optionId })
        applyStateResponse(data, sid)
      }), [run, sid, applyStateResponse])

      const doCopy = useCallback((text) => {
        copyText(text).then((ok) => {
          if (ok) flash(tt('msg.copied', '已复制到剪贴板'))
          else flash(tt('msg.copyFailed', '复制失败'), true)
        })
      }, [flash, tt])

      const doRefresh = useCallback(() => run('refresh', async () => {
        await load()
        try {
          const data = await apiGet(`/usage?refresh=1`)
          if (data.usage) {
            const cur = snapRef.current
            if (cur) setSnap({ ...cur, usage: data.usage })
          }
        } catch { /* usage is best-effort */ }
      }), [run, load, setSnap])

      const doRefreshUsage = useCallback(() => run('usage', async () => {
        const data = await apiGet('/usage?refresh=1')
        if (data.usage) {
          const cur = snapRef.current
          if (cur) setSnap({ ...cur, usage: data.usage })
        }
      }), [run, setSnap])

      const doSaveSettings = useCallback(() => {
        if (!settingsDraft) return
        run('settings', async () => {
          const data = await apiPost('/settings', {
            kimiBin: settingsDraft.kimiBin,
            defaultCwd: settingsDraft.defaultCwd,
            defaultModel: settingsDraft.defaultModel,
            defaultThinking: settingsDraft.defaultThinking,
            defaultMode: settingsDraft.defaultMode,
            idleMinutes: num(settingsDraft.idleMinutes, 15),
            usagePollSeconds: num(settingsDraft.usagePollSeconds, 120),
            kapContinuationEnabled: Boolean(settingsDraft.kapContinuationEnabled),
          })
          const cur = snapRef.current
          if (cur && data.settings) setSnap({ ...cur, settings: data.settings })
          setShowSettings(false)
          flash(tt('msg.settingsSaved', '设置已保存'))
        })
      }, [settingsDraft, run, setSnap, flash, tt])

      const openSettings = useCallback(() => {
        setSettingsDraft({ ...settings })
        setKapError(null)
        setShowSettings((v) => !v)
      }, [settings])

      const doSelfcheck = useCallback(async () => {
        setScRunning(true)
        setScError(null)
        try {
          const data = await apiGet('/selfcheck')
          if (data && data.report) setScReport(data.report)
          else setScError(`${tt('label.selfcheck.failed', '自检请求失败：')}${tt('label.config.unknownReason', '未知原因')}`)
        } catch (err) {
          setScError(`${tt('label.selfcheck.failed', '自检请求失败：')}${err && err.message ? err.message : err}`)
        } finally {
          setScRunning(false)
        }
      }, [tt])

      const copySelfcheck = useCallback(() => {
        if (!scReport) return
        copyText(JSON.stringify(scReport, null, 2)).then((ok) => {
          if (ok) flash(tt('msg.copied', '已复制到剪贴板'))
          else flash(tt('msg.copyFailed', '复制失败'), true)
        })
      }, [scReport, flash, tt])

      const doLoadKapStatus = useCallback(async () => {
        setKapError(null)
        try {
          const data = await apiGet(`/kap/status?sessionId=${encodeURIComponent(sid)}`)
          setKapStatus(data && data.kap ? data.kap : null)
        } catch (err) {
          setKapStatus(null)
          setKapError(err && err.message ? err.message : String(err))
        }
      }, [sid])

      const doListKapSessions = useCallback(async () => {
        setKapBusy('list')
        setKapError(null)
        try {
          const data = await apiGet(`/kap/sessions?sessionId=${encodeURIComponent(sid)}&limit=50`)
          const list = data && Array.isArray(data.sessions) ? data.sessions : []
          setKapSessions(list)
          setKapChoice((prev) => (prev && list.some((s) => s.id === prev) ? prev : (list[0] && list[0].id) || ''))
        } catch (err) {
          setKapError(err && err.message ? err.message : String(err))
        } finally {
          setKapBusy('')
        }
      }, [sid])

      const doImportKap = useCallback(async () => {
        if (!kapChoice) return
        setKapBusy('import')
        setKapError(null)
        try {
          const data = await apiPost('/kap/import', { sessionId: sid, kapSessionId: kapChoice })
          applyStateResponse(data, sid)
          const replayCount = data && typeof data.replayCount === 'number' ? data.replayCount : 0
          flash(replayCount > 0
            ? tt('msg.kap.imported', '已导入 KAP 会话（原会话内容已回放）')
            : tt('msg.kap.importedEmpty', '已接入 KAP 会话（该会话没有可回放的历史内容）'))
          setKapSessions([])
          setKapChoice('')
        } catch (err) {
          setKapError(err && err.message ? err.message : String(err))
        } finally {
          setKapBusy('')
        }
      }, [kapChoice, sid, applyStateResponse, flash, tt])

      const doToggleReplay = useCallback(async (threadId) => {
        if (replayOpen === threadId) { setReplayOpen(null); setReplayData(null); return }
        setReplayLoading(threadId)
        setReplayData(null)
        try {
          const data = await apiGet(`/threads/${encodeURIComponent(threadId)}/replay?sessionId=${encodeURIComponent(sid)}`)
          setReplayData(data && data.replay ? data.replay : null)
          setReplayOpen(threadId)
        } catch (err) {
          flash(`${tt('msg.actionFailed', '操作失败：')}${err && err.message ? err.message : err}`, true)
        } finally {
          setReplayLoading('')
        }
      }, [replayOpen, sid, flash, tt])

      // ---- render ----
      if (!sid) {
        return h('div', { className: 'duk-root' },
          h('style', null, CSS),
          h('div', { className: 'duk-head' }, h('span', { className: 'duk-title' }, tt('tab.title', 'Kimi 协同'))),
          h('div', { className: 'duk-empty' }, tt('label.empty.noSession', '请先打开一个 DSH 会话。')),
        )
      }

      const modelOpt = activeThread && activeThread.configOptions ? activeThread.configOptions.find((o) => o.id === 'model') : null
      const thinkingOpt = activeThread && activeThread.configOptions ? activeThread.configOptions.find((o) => o.id === 'thinking') : null
      const modeOpt = activeThread && activeThread.configOptions ? activeThread.configOptions.find((o) => o.id === 'mode') : null
      const modelChoices = modelOpt && Array.isArray(modelOpt.options) && modelOpt.options.length
        ? modelOpt.options.map((o) => ({ value: o.value, label: o.name || o.value }))
        : []
      const thinkingChoices = thinkingOpt && Array.isArray(thinkingOpt.options) && thinkingOpt.options.length
        ? thinkingOpt.options.map((o) => ({ value: o.value, label: o.name || o.value }))
        : thinkingLevels.map((v) => ({ value: v, label: v }))
      const modeChoices = modeOpt && Array.isArray(modeOpt.options) && modeOpt.options.length
        ? modeOpt.options.map((o) => ({ value: o.value, label: o.name || o.value }))
        : modes.map((v) => ({ value: v, label: tt(`label.mode.${v}`, v) }))
      // v0.4.1 config semantics: `thread.config` is the user's DESIRED value; the ACP
      // configOptions/modes currentValue is the ACTUAL value Kimi reported. Show both so a
      // value queued for "next task" is never mistaken for one already in effect.
      const actualConfig = {
        model: (modelOpt && modelOpt.currentValue) || '',
        thinking: (thinkingOpt && thinkingOpt.currentValue) || '',
        mode: ((activeThread && activeThread.modes && activeThread.modes.currentModeId) || (modeOpt && modeOpt.currentValue) || '') || '',
      }
      const desiredConfig = {
        model: (activeThread && activeThread.config && activeThread.config.model) || '',
        thinking: (activeThread && activeThread.config && activeThread.config.thinking) || '',
        mode: (activeThread && activeThread.config && activeThread.config.mode) || settings.defaultMode || 'default',
      }
      const curModel = desiredConfig.model
      const curThinking = desiredConfig.thinking
      const curMode = desiredConfig.mode || actualConfig.mode || 'default'
      const acpOnline = Boolean(activeThread && activeThread.acpSessionId)
      const pendingBits = []
      if (activeThread) {
        if (desiredConfig.model && desiredConfig.model !== actualConfig.model) pendingBits.push(`model=${desiredConfig.model}`)
        if (desiredConfig.thinking && desiredConfig.thinking !== actualConfig.thinking) pendingBits.push(`thinking=${desiredConfig.thinking}`)
        if (desiredConfig.mode && actualConfig.mode && desiredConfig.mode !== actualConfig.mode) pendingBits.push(`mode=${desiredConfig.mode}`)
      }
      const offlineLabel = tt('label.config.offline', '未连接')
      const actualText = `${tt('label.config.actual', '实际生效')}: model=${actualConfig.model || (acpOnline ? '—' : offlineLabel)} · thinking=${actualConfig.thinking || (acpOnline ? '—' : offlineLabel)} · mode=${actualConfig.mode || (acpOnline ? tt('label.config.unknown', '未知') : offlineLabel)}`
      const pendingText = pendingBits.length ? `${tt('label.config.pending', '待生效（下一次任务应用）')}: ${pendingBits.join(' · ')}` : ''

      const onModeChange = (value) => {
        if ((value === 'auto' || value === 'yolo') && typeof window !== 'undefined' && !window.confirm(tt('label.warning.auto', '确定切换？'))) return
        doConfig({ mode: value })
      }

      const head = h('div', { className: 'duk-head' },
        h(Dot, { status: conn === 'live' ? 'live' : conn === 'reconnecting' ? 'reconnecting' : '' }),
        h('span', { className: 'duk-title' }, tt('tab.title', 'Kimi 协同')),
        h('span', { className: 'duk-sub', title: tt('panel.subtitle', '') }, activeThread ? activeThread.cwd : tt('panel.subtitle', '')),
        h('button', { className: 'duk-btn', disabled: Boolean(busy), onClick: doRefresh, title: tt('btn.refresh', '刷新') }, tt('btn.refresh', '刷新')),
        h('button', { className: 'duk-btn', onClick: openSettings }, tt('btn.settings', '设置')),
      )

      const settingsPanel = showSettings && settingsDraft
        ? h('div', { className: 'duk-settings' },
            h('div', { className: 'duk-section-label' }, tt('label.settings', '插件设置')),
            h('div', { className: 'duk-field' }, h('label', null, tt('label.settings.kimiBin', 'kimi 可执行文件')),
              h('input', { className: 'duk-input', value: settingsDraft.kimiBin || '', onChange: (e) => setSettingsDraft({ ...settingsDraft, kimiBin: e.target.value }) })),
            h('div', { className: 'duk-field' }, h('label', null, tt('label.settings.defaultCwd', '默认工作目录')),
              h('input', { className: 'duk-input', value: settingsDraft.defaultCwd || '', onChange: (e) => setSettingsDraft({ ...settingsDraft, defaultCwd: e.target.value }) })),
            h('div', { className: 'duk-field' }, h('label', null, tt('label.settings.defaultModel', '默认模型')),
              h('input', { className: 'duk-input', value: settingsDraft.defaultModel || '', onChange: (e) => setSettingsDraft({ ...settingsDraft, defaultModel: e.target.value }) })),
            h('div', { className: 'duk-row' },
              h('div', { className: 'duk-field', style: { flex: 1 } }, h('label', null, tt('label.settings.defaultThinking', '默认思考深度')),
                h('select', { className: 'duk-select', value: settingsDraft.defaultThinking || '', onChange: (e) => setSettingsDraft({ ...settingsDraft, defaultThinking: e.target.value }) },
                  h('option', { value: '' }, tt('label.thinking.inherit', '跟随 Kimi 配置')),
                  thinkingLevels.map((v) => h('option', { key: v, value: v }, v)))),
              h('div', { className: 'duk-field', style: { flex: 1 } }, h('label', null, tt('label.settings.defaultMode', '默认审批模式')),
                h('select', { className: 'duk-select', value: settingsDraft.defaultMode || 'default', onChange: (e) => setSettingsDraft({ ...settingsDraft, defaultMode: e.target.value }) },
                  modes.map((v) => h('option', { key: v, value: v }, tt(`label.mode.${v}`, v))))),
            ),
            h('div', { className: 'duk-row' },
              h('div', { className: 'duk-field', style: { flex: 1 } }, h('label', null, tt('label.settings.idleMinutes', '空闲回收分钟数')),
                h('input', { className: 'duk-input', type: 'number', value: settingsDraft.idleMinutes, onChange: (e) => setSettingsDraft({ ...settingsDraft, idleMinutes: e.target.value }) })),
              h('div', { className: 'duk-field', style: { flex: 1 } }, h('label', null, tt('label.settings.usagePollSeconds', '用量轮询秒数')),
                h('input', { className: 'duk-input', type: 'number', value: settingsDraft.usagePollSeconds, onChange: (e) => setSettingsDraft({ ...settingsDraft, usagePollSeconds: e.target.value }) })),
            ),
            h('div', { className: 'duk-row' },
              h('button', { className: 'duk-btn duk-primary', disabled: Boolean(busy), onClick: doSaveSettings }, tt('btn.save', '保存设置')),
              h('button', { className: 'duk-btn', onClick: () => setShowSettings(false) }, tt('btn.cancelEdit', '取消')),
            ),
            h('div', { className: 'duk-selfcheck' },
              h('div', { className: 'duk-section-label' }, tt('label.selfcheck', '诊断与自检')),
              h('div', { className: 'duk-row' },
                h('button', { className: 'duk-btn', disabled: scRunning, onClick: doSelfcheck },
                  scRunning ? tt('label.selfcheck.running', '自检中…') : tt('btn.selfcheck', '运行自检')),
                scReport
                  ? h('button', { className: 'duk-btn', onClick: copySelfcheck }, tt('btn.copyReport', '复制报告'))
                  : null,
              ),
              scError ? h('div', { className: 'duk-config-hint err' }, scError) : null,
              scReport
                ? h('div', { className: 'duk-selfcheck-list' },
                    h('div', { className: 'duk-muted' }, `${tt('label.selfcheck.checkedAt', '检查时间')}: ${fmtClock(scReport.checkedAt)} · v${scReport.pluginVersion || '?'}`),
                    (scReport.checks || []).map((c) => h('div', { key: c.id, className: 'duk-selfcheck-item' },
                      h('span', { className: `duk-sc-dot ${c.status || 'unknown'}` }),
                      h('div', { className: 'duk-sc-body' },
                        h('div', { className: 'duk-sc-title' }, `${tt(`selfcheck.title.${c.id}`, c.title || c.id)} · ${tt(`selfcheck.status.${c.status}`, c.status || 'unknown')}`),
                        h('div', { className: 'duk-sc-summary' }, c.summary || ''),
                        c.detail ? h('div', { className: 'duk-sc-detail' }, c.detail) : null,
                      ),
                    )),
                  )
                : h('div', { className: 'duk-muted' }, tt('label.selfcheck.empty', '尚未运行自检')),
            ),
            h('div', { className: 'duk-kap' },
              h('div', { className: 'duk-section-label' }, tt('label.kap', 'KAP 续接（可选）')),
              h('label', { className: 'duk-check' },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(settingsDraft.kapContinuationEnabled),
                  onChange: (e) => setSettingsDraft({ ...settingsDraft, kapContinuationEnabled: e.target.checked }),
                }),
                tt('label.kap.enabled', '启用 KAP 续接'),
              ),
              h('div', { className: 'duk-muted' }, tt('label.kap.hint', '')),
              kapStatus && kapStatus.enabled
                ? h('div', { className: 'duk-kap-status' },
                    h('span', { className: 'duk-muted' },
                      kapStatus.available
                        ? `${tt('label.kap.status', 'KAP 状态')}: ${tt('label.kap.status.available', '可用')}${kapStatus.version ? ` · ${kapStatus.version}` : ''}`
                        : `${tt('label.kap.status', 'KAP 状态')}: ${tt('label.kap.status.unavailable', '不可用')}${kapStatus.reason ? ` · ${kapStatus.reason}` : ''}`),
                    h('button', { className: 'duk-btn', onClick: doLoadKapStatus }, tt('btn.kap.refresh', '刷新状态')),
                  )
                : h('div', { className: 'duk-kap-status' },
                    h('span', { className: 'duk-muted' }, `${tt('label.kap.status', 'KAP 状态')}: ${tt('label.kap.status.disabled', '未启用')}`),
                    h('button', { className: 'duk-btn', onClick: doLoadKapStatus }, tt('btn.kap.refresh', '刷新状态')),
                  ),
              kapStatus && kapStatus.enabled && kapStatus.available
                ? h('div', { className: 'duk-kap' },
                    h('div', { className: 'duk-row' },
                      h('button', { className: 'duk-btn', disabled: Boolean(kapBusy), onClick: doListKapSessions },
                        kapBusy === 'list' ? tt('label.selfcheck.running', '处理中…') : tt('btn.kap.list', '列出会话')),
                    ),
                    kapError ? h('div', { className: 'duk-config-hint err' }, kapError) : null,
                    kapSessions.length
                      ? h('div', { className: 'duk-kap-list' },
                          kapSessions.map((s) => h('label', { key: s.id, className: 'duk-kap-item' },
                            h('input', { type: 'radio', name: 'duk-kap-choice', checked: kapChoice === s.id, onChange: () => setKapChoice(s.id) }),
                            h('span', { className: 'duk-muted' }, `${s.title || s.id}${s.updatedAt ? ` · ${fmtClock(s.updatedAt)}` : ''}`),
                          )),
                          h('div', { className: 'duk-row' },
                            h('button', { className: 'duk-btn duk-primary', disabled: Boolean(kapBusy) || !kapChoice, onClick: doImportKap },
                              kapBusy === 'import' ? tt('label.selfcheck.running', '处理中…') : tt('btn.kap.import', '导入为新线程')),
                          ),
                        )
                      : null,
                  )
                : null,
            ),
          )
        : null

      const threadRow = h('div', { className: 'duk-threads' },
        threads.length
          ? threads.map((th) => h('div', {
              key: th.id,
              className: `duk-chip ${activeThread && activeThread.id === th.id ? 'active' : ''}`,
              onClick: () => doSelectThread(th.id),
              title: `${th.title}${th.cwd ? ` · ${th.cwd}` : ''}`,
            },
              h(Dot, { status: th.status }),
              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, th.title || th.id),
              th.origin === 'kap' ? h('span', { className: 'duk-tag' }, 'KAP') : null,
            ))
          : h('span', { className: 'duk-muted' }, tt('label.threads', '协同线程')),
        h('span', { className: 'duk-spacer' }),
        h('button', { className: 'duk-btn', disabled: Boolean(busy), onClick: doCreateThread }, `+ ${tt('btn.newThread', '新线程')}`),
      )

      const replayBar = activeThread && activeThread.origin === 'kap' && activeThread.replayCount > 0
        ? h('div', { className: 'duk-replay' },
            h('div', { className: 'duk-row' },
              h('button', { className: 'duk-btn', disabled: replayLoading === activeThread.id, onClick: () => doToggleReplay(activeThread.id) },
                replayLoading === activeThread.id
                  ? tt('label.selfcheck.running', '处理中…')
                  : replayOpen === activeThread.id
                    ? tt('label.replay.close', '收起回放')
                    : `${tt('label.replay.open', '查看回放')} (${activeThread.replayCount})`),
            ),
            replayOpen === activeThread.id
              ? h('div', { className: 'duk-replay-list' },
                  replayData && Array.isArray(replayData.items) && replayData.items.length
                    ? replayData.items.map((item, i) => item.role === 'tool'
                        ? h('div', { key: i, className: 'duk-muted duk-replay-item' }, `[${item.kind || 'tool'}] ${item.title || item.toolCallId || ''} · ${item.status || ''}`)
                        : h('div', { key: i, className: 'duk-replay-item' },
                            h('span', { className: 'duk-muted' }, `${item.role === 'user' ? tt('label.replay.user', '用户') : tt('label.replay.assistant', 'Kimi')}：`),
                            item.text || ''))
                    : h('div', { className: 'duk-muted' }, tt('label.replay.empty', '没有可回放的内容')),
                  replayData && replayData.truncated ? h('div', { className: 'duk-muted' }, tt('label.replay.truncated', '回放内容过长，已保留最近的部分')) : null,
                )
              : null,
          )
        : null

      const configRow = activeThread
        ? h('div', { className: 'duk-config' },
            h('span', { className: 'duk-section-label' }, tt('label.config', '模型 / 思考 / 模式')),
            modelChoices.length
              ? h('select', { className: 'duk-select', value: curModel, disabled: Boolean(busy), onChange: (e) => doConfig({ model: e.target.value }), title: 'model' },
                  h('option', { value: '' }, tt('label.model.inherit', '跟随 Kimi 配置')),
                  modelChoices.map((o) => h('option', { key: o.value, value: o.value }, o.label)))
              : null,
            h('select', { className: 'duk-select', value: curThinking, disabled: Boolean(busy), onChange: (e) => doConfig({ thinking: e.target.value }), title: 'thinking' },
              h('option', { value: '' }, tt('label.thinking.inherit', '跟随 Kimi 配置')),
              thinkingChoices.map((o) => h('option', { key: o.value, value: o.value }, o.label))),
            h('select', { className: 'duk-select', value: curMode, disabled: Boolean(busy), onChange: (e) => onModeChange(e.target.value), title: 'mode' },
              modeChoices.map((o) => h('option', { key: o.value, value: o.value }, o.label))),
            h('span', { className: 'duk-muted' }, activeThread.acpSessionId ? tt('label.acp.connected', '已接 Kimi 会话') : tt('label.acp.disconnected', '未接 Kimi 会话')),
            h('span', { className: 'duk-spacer' }),
            h('button', { className: 'duk-btn duk-danger', disabled: Boolean(busy), onClick: () => doDeleteThread(activeThread.id) }, tt('btn.delete', '删除线程')),
            h('div', { style: { flexBasis: '100%' }, className: 'duk-muted' }, actualText),
            pendingText ? h('div', { style: { flexBasis: '100%' }, className: 'duk-muted' }, pendingText) : null,
            configHint ? h('div', { style: { flexBasis: '100%' }, className: `duk-config-hint ${configHint.err ? 'err' : ''}` }, configHint.text) : null,
          )
        : null

      // Reviewer tab row: independent from the thread chips row (Kimi review S5).
      const reviewerRow = h('div', { className: 'duk-reviewers', role: 'tablist', 'aria-label': tt('reviewer.row', '评审者') },
        REVIEWERS.map((r) => h('button', {
          key: r.id,
          type: 'button',
          role: 'tab',
          'aria-selected': activeReviewer === r.id,
          className: `duk-reviewer-tab ${activeReviewer === r.id ? 'active' : ''}`,
          title: tt('reviewer.hint', '当前版本仅内置 Kimi 评审者；多评审者将在后续版本提供。'),
          onClick: () => setActiveReviewer(r.id),
        }, tt(r.labelKey, 'Kimi Code'))),
        h('span', { className: 'duk-muted duk-tag' }, tt('reviewer.single', '单评审者')),
      )

      const list = h('div', { className: 'duk-list', ref: listRef, onScroll: onListScroll },
        !activeThread
          ? h('div', { className: 'duk-empty' }, tt('label.empty.noThread', '还没有协同线程。'))
          : tasks.length === 0
            ? h('div', { className: 'duk-empty' }, tt('label.empty.noTasks', '这个线程还没有任务。'))
            : tasks.map((task) => h(TaskCard, {
                key: task.id,
                task,
                now,
                tt,
                busy,
                copiedId,
                onCancel: doCancel,
                onRetry: doRetry,
                onResend: doResend,
                onResolvePermission: doResolvePermission,
                onCopy: doCopy,
              })),
      )

      const composer = h('div', { className: 'duk-composer' },
        h('textarea', {
          className: 'duk-textarea',
          placeholder: tt('placeholder.composer', '给 Kimi 发消息…'),
          value: draft,
          rows: 3,
          onChange: (e) => setDraft(e.target.value),
          onKeyDown: (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              doSend()
            }
          },
        }),
        h('div', { className: 'duk-row' },
          h('button', { className: 'duk-btn duk-primary', disabled: Boolean(busy) || !draft.trim(), onClick: doSend },
            busy === 'send' ? '…' : tt('btn.send', '发送')),
          h('span', { className: 'duk-muted' }, activeThread ? `→ ${activeThread.title}` : `→ ${tt('composer.newThread', '新线程')}`),
        ),
      )

      const toastEl = toast
        ? h('div', { className: `duk-toast ${toast.err ? 'err' : ''}` }, toast.text)
        : null

      // Output that arrives when no task is waiting (a Kimi background turn finishing in this
      // session) is shown separately so it is never mistaken for the next task's result.
      const background = activeThread && activeThread.background ? activeThread.background : null
      const bgTools = background && Array.isArray(background.tools) ? background.tools : []
      const backgroundEl = background && (background.resultText || background.thinkingText || bgTools.length)
        ? h('div', { className: 'duk-card duk-background' },
            h('div', { className: 'duk-card-head' },
              h('span', { className: 'duk-card-title' }, tt('label.background', 'Kimi 后台更新')),
              h('span', { className: 'duk-muted' }, tt('label.background.hint', '任务之外收到的 Kimi 输出')),
              background.updatedAt ? h('span', { className: 'duk-muted' }, fmtClock(background.updatedAt)) : null,
            ),
            background.thinkingText ? h('pre', { className: 'duk-pre' }, background.thinkingText) : null,
            bgTools.length
              ? h('div', { className: 'duk-tools' }, bgTools.map((tool, i) => h(ToolRow, { key: tool.toolCallId || i, tool, tt, onCopy: doCopy })))
              : null,
            background.resultText ? h('pre', { className: 'duk-pre result' }, background.resultText) : null,
          )
        : null

      return h('div', { className: 'duk-root' },
        h('style', null, CSS),
        head,
        settingsPanel,
        h(UsageStrip, { usage: snap && snap.usage, tt, onRefresh: doRefreshUsage, busy: Boolean(busy) }),
        reviewerRow,
        threadRow,
        replayBar,
        configRow,
        list,
        backgroundEl,
        toastEl,
        composer,
      )
    }

    function KimiTabTitle(props) {
      const { t } = props
      const tr = typeof t === 'function' ? t : (key) => key
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
        h('span', { style: { fontSize: '11px' } }, '◆'),
        tr('tab.title') && tr('tab.title') !== 'tab.title' ? tr('tab.title') : 'Kimi 协同',
      )
    }

    // ---------------------------------------------------------------- plugin half
    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-use-kimi: dictionaries')
        const t = ctx.locale.bind(NS)

        // Right-sidebar tab type. Title is a constant; the slot renders the real content.
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          title: () => t('tab.title'),
          // Listed on the right sidebar guide ("开始") page so the panel can be opened
          // without waiting for a Kimi task to auto-open it.
          guide: [{
            id: 'open',
            order: 45,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
          }],
        }), 'dsh-use-kimi: right sidebar tab type')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
        }, KimiPanel)), 'dsh-use-kimi: right sidebar panel')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: TAB_ID,
          locale: NS,
        }, KimiTabTitle)), 'dsh-use-kimi: right sidebar tab title')

        // Auto-open/focus the panel when a Kimi task for the on-screen DSH session becomes active.
        // The stream is bound to the mounted session only: switching sessions reconnects with
        // the new sessionId, so the browser never receives another session's task events.
        ctx.effect(() => {
          let es = null
          let activeSid = ''
          let last = { sid: '', at: 0 }
          const close = () => {
            if (es) { try { es.close() } catch { /* ignore */ } es = null }
          }
          const open = (sid) => {
            const next = sid ? String(sid) : ''
            if (next === activeSid && (es || !next)) return
            activeSid = next
            close()
            if (!next) return
            try {
              es = new EventSource(`/kimi/api/events?sessionId=${encodeURIComponent(next)}`)
            } catch {
              es = null
              return
            }
            es.onmessage = (ev) => {
              let msg
              try { msg = JSON.parse(ev.data) } catch { return }
              if (!msg || msg.type !== 'task' || !msg.task) return
              if (msg.dshSessionId !== activeSid) return
              const st = msg.task.status
              if (!ACTIVE[st]) return
              const now = Date.now()
              if (last.sid === activeSid && now - last.at < 3000) return
              last = { sid: activeSid, at: now }
              try {
                ctx.sidebarRight.openTab(TAB_KIND, { params: { sessionId: activeSid, taskId: msg.task.id || '' } })
                if (ctx.sidebarRight && typeof ctx.sidebarRight.isExpanded === 'function' && !ctx.sidebarRight.isExpanded()) {
                  ctx.sidebarRight.toggleExpanded()
                }
              } catch {
                /* tab system not ready or session gone */
              }
            }
          }
          let unsubscribe = null
          try {
            const mounted = ctx.sidebarRight && ctx.sidebarRight.mounted
            if (mounted && typeof mounted.subscribe === 'function') {
              unsubscribe = mounted.subscribe(() => open(mounted.getSnapshot()))
              open(mounted.getSnapshot())
            }
          } catch {
            /* sidebarRight unavailable */
          }
          return () => {
            if (typeof unsubscribe === 'function') { try { unsubscribe() } catch { /* ignore */ } }
            close()
          }
        }, 'dsh-use-kimi: auto-open panel on active task')
      },
    }
  },
})
