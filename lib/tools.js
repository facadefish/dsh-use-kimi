/**
 * lib/tools.js — the six DSH tools that let the main conversation drive Kimi directly.
 *
 * They are plain `ToolDefinition` objects, registered through ctx.tools.register. Nothing is
 * imported from @deepseek-ai/* on purpose: the bundle must install with zero third-party
 * resolution risk.
 *
 * Every tool that produces a session also moves the panel's watch to that session, because
 * the point of the panel is to SEE what the handoff is doing.
 */
import { KapError } from './kap.js'

const text = (value) => [{ type: 'text', text: String(value) }]

const PASSTHROUGH = { type: 'object', additionalProperties: true }

function fmtPct(ratio) {
  if (typeof ratio !== 'number' || Number.isNaN(ratio)) return '?'
  return `${Math.round(ratio * 100)}%`
}

function fmtWhen(iso) {
  if (!iso) return '未知'
  const t = Date.parse(iso)
  if (!t) return String(iso)
  const mins = Math.max(0, Math.round((t - Date.now()) / 60000))
  if (mins < 60) return `${mins} 分钟后`
  const hours = Math.floor(mins / 60)
  return `${hours} 小时 ${mins % 60} 分后`
}

function shortJson(value, max = 600) {
  try {
    const s = typeof value === 'string' ? value : JSON.stringify(value)
    if (!s) return ''
    return s.length > max ? `${s.slice(0, max)}…` : s
  } catch {
    return ''
  }
}

function pendingSummary(items) {
  return (items || []).map((it) => ({
    interactionId: it.interaction_id,
    kind: it.kind,
    toolName: it.request && it.request.tool_name ? it.request.tool_name : '',
    action: it.request && it.request.action ? it.request.action : '',
    expiresAt: it.request && it.request.expires_at ? it.request.expires_at : '',
  }))
}

export function registerTools(ctx, hub) {
  const disposers = []

  // ---------------------------------------------------------------- kimi_usage
  disposers.push(
    ctx.tools.register({
      name: 'kimi_usage',
      description:
        '查看本机 Kimi Code 的登录账号、5 小时/7 天额度已用比例与重置时间、压力档位（ample/normal/tight/critical）以及模型分派建议（充足用主力、偏紧降档、告急先停，默认避开 2x 计费的 highspeed）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderUsage(v)) },
      async execute() {
        await hub.ensureOnline()
        const usage = await hub.refreshUsage().catch(() => hub.usage)
        const pressure = hub.pressure()
        const suggestion = hub.suggestions()
        const user = hub.user
        return {
          online: hub.online,
          status: hub.status,
          version: hub.conn ? hub.conn.version : '',
          origin: hub.conn ? hub.conn.origin : '',
          account: user
            ? {
                nickname: user.nickname || '',
                level: user.userLevelName || user.userLevel || '',
                region: user.region || '',
                status: user.status || '',
              }
            : null,
          pressure: pressure.level,
          remaining: pressure.remaining,
          windows: pressure.windows.map((w) => ({
            window: w.key,
            usedRatio: w.usedRatio,
            remaining: w.remaining,
            resetAt: w.resetAt,
          })),
          suggestions: suggestion.suggestions,
          models: hub.models.map((m) => `${m.provider}/${m.model}`),
          raw: usage ? { quota: usage.quota || null, kind: usage.kind || '' } : null,
        }
      },
    }),
  )

  // ---------------------------------------------------------------- kimi_status
  disposers.push(
    ctx.tools.register({
      name: 'kimi_status',
      description:
        '查看某个 Kimi 会话的当前状态：标题、工作目录、活动状态（idle/turn/background）、待审批或待回答的交互、最近若干回合的结果与回复摘要。不传 sessionId 时用面板正在跟的会话，否则用最近更新的会话。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Kimi 会话 id（session_xxx）；省略则自动选择' },
          limit: { type: 'number', description: '返回最近多少个回合，默认 5，最大 20' },
        },
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderStatus(v)) },
      async execute(args) {
        await hub.ensureOnline()
        const sid = String((args && args.sessionId) || hub.watchSid || hub.latestSessionId() || '')
        if (!sid) throw new KapError('没有可用的 Kimi 会话', { code: -4 })
        const limit = Math.min(20, Math.max(1, Number(args && args.limit) || 5))
        const info = await hub.sessionInfo(sid)
        const turns = await hub.turns(sid, Math.max(limit, 5))
        const pending = await hub.pendingInteractions(sid).catch(() => [])
        const recent = turns.slice(-limit).map((t) => {
          const texts = (t.items || [])
            .filter((i) => i && i.type === 'assistant_message' && i.text)
            .map((i) => i.text)
          const toolNames = (t.items || [])
            .filter((i) => i && i.type === 'tool_call' && i.name)
            .map((i) => i.name)
          return {
            ordinal: t.ordinal,
            status: t.status,
            outcome: t.outcome || '',
            toolCalls: toolNames,
            preview: texts.join('\n\n').slice(0, 400),
          }
        })
        return {
          online: hub.online,
          watched: hub.watchSid,
          session: {
            id: info.id,
            title: info.title,
            cwd: info.cwd,
            activity: info.activity,
            pendingInteraction: info.pending_interaction,
            lastTurnOutcome: info.last_turn_outcome,
            updatedAt: info.updated_at,
          },
          pending: pendingSummary(pending),
          turns: recent,
        }
      },
    }),
  )

  // ---------------------------------------------------------------- kimi_send
  disposers.push(
    ctx.tools.register({
      name: 'kimi_send',
      description:
        '给已有的 Kimi 会话发一条提示。默认立即返回（回合在 Kimi 后台继续跑，面板会实时显示）；wait=true 时等到回合结束或出现待审批，并带回 Kimi 最后的回复文本。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要发给 Kimi 的提示内容' },
          sessionId: { type: 'string', description: '目标会话 id；省略则用最近更新的会话' },
          wait: { type: 'boolean', description: '是否等待回合结束，默认 false' },
          timeoutMs: { type: 'number', description: 'wait=true 时的最长等待毫秒数，默认 120000' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderSend(v)) },
      async execute(args) {
        await hub.ensureOnline()
        const prompt = String((args && args.text) || '').trim()
        if (!prompt) throw new KapError('text 不能为空', { code: -3 })
        const sid = String((args && args.sessionId) || hub.latestSessionId() || '')
        if (!sid) throw new KapError('没有可用的 Kimi 会话', { code: -4 })
        const sent = await hub.sendPrompt(sid, prompt, { prefix: 'dsh-send' })
        const out = { sessionId: sid, promptId: sent.promptId, waited: false, state: 'queued' }
        if (args && args.wait) {
          const waited = await hub.waitIdle(sid, { timeoutMs: Number(args.timeoutMs) || 120000 })
          out.waited = true
          out.state = waited.state
          if (waited.state === 'pending') out.pending = pendingSummary(waited.pending)
          const last = await hub.lastAssistantText(sid).catch(() => ({ text: '', outcome: '' }))
          out.reply = last.text
          out.outcome = last.outcome
        }
        return out
      },
    }),
  )

  // ---------------------------------------------------------------- kimi_handoff
  disposers.push(
    ctx.tools.register({
      name: 'kimi_handoff',
      description:
        '把一段任务交棒给 Kimi：新建一个 Kimi 会话（可指定工作目录、标题、模型、审批模式），立即发送提示，并可选等待结果。默认 permission_mode=manual，这样写文件/执行命令会停下来等人在面板里审批。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '交给 Kimi 的完整任务描述' },
          cwd: { type: 'string', description: '会话工作目录；省略则用当前 DSH 工作目录' },
          title: { type: 'string', description: '会话标题' },
          model: { type: 'string', description: '模型，形如 kimi-code/k3；省略用设置里的默认模型' },
          permissionMode: {
            type: 'string',
            description: '审批模式：manual（人工审批，默认）| auto | yolo',
          },
          wait: { type: 'boolean', description: '是否等待回合结束或出现待审批，默认 false' },
          timeoutMs: { type: 'number', description: 'wait=true 时的最长等待毫秒数，默认 120000' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderSend(v)) },
      async execute(args) {
        await hub.ensureOnline()
        const prompt = String((args && args.text) || '').trim()
        if (!prompt) throw new KapError('text 不能为空', { code: -3 })
        const session = await hub.createSession({
          cwd: args.cwd,
          title: args.title,
          model: args.model,
          permissionMode: args.permissionMode,
        })
        const sid = session && session.id
        if (!sid) throw new KapError('创建 Kimi 会话失败：返回值里没有 id', { code: -5 })
        const sent = await hub.sendPrompt(sid, prompt, { prefix: 'dsh-handoff' })
        const out = {
          sessionId: sid,
          title: session.title || '',
          cwd: session.cwd || '',
          promptId: sent.promptId,
          waited: false,
          state: 'queued',
        }
        if (args.wait) {
          const waited = await hub.waitIdle(sid, { timeoutMs: Number(args.timeoutMs) || 120000 })
          out.waited = true
          out.state = waited.state
          if (waited.state === 'pending') out.pending = pendingSummary(waited.pending)
          const last = await hub.lastAssistantText(sid).catch(() => ({ text: '', outcome: '' }))
          out.reply = last.text
          out.outcome = last.outcome
        }
        return out
      },
    }),
  )

  // ---------------------------------------------------------------- kimi_approve
  disposers.push(
    ctx.tools.register({
      name: 'kimi_approve',
      description:
        '回答 Kimi 的待审批请求（approval）。只能用于 permission_mode=manual 的会话；决策必须是人给的，不要自己替人放行高风险写文件/执行命令。省略 interactionId 时自动取该会话第一个待审批项。',
      parameters: {
        type: 'object',
        properties: {
          decision: { type: 'string', description: 'approved | rejected | cancelled' },
          sessionId: { type: 'string', description: '会话 id；省略用面板正在跟的会话' },
          interactionId: { type: 'string', description: '交互 id；省略自动选第一个待审批项' },
          feedback: { type: 'string', description: '拒绝/取消时可附带给 Kimi 的说明' },
        },
        required: ['decision'],
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderApprove(v)) },
      async execute(args) {
        await hub.ensureOnline()
        const decision = String((args && args.decision) || '')
        if (!['approved', 'rejected', 'cancelled'].includes(decision)) {
          throw new KapError('decision 必须是 approved / rejected / cancelled', { code: -3 })
        }
        const sid = String((args && args.sessionId) || hub.watchSid || hub.latestSessionId() || '')
        if (!sid) throw new KapError('没有可用的 Kimi 会话', { code: -4 })
        let interactionId = String((args && args.interactionId) || '')
        if (!interactionId) {
          const pending = await hub.pendingInteractions(sid)
          const approval = pending.find((p) => p && p.kind === 'approval')
          if (!approval) throw new KapError('该会话当前没有待审批的请求', { code: -6 })
          interactionId = approval.interaction_id
        }
        await hub.answerInteraction(sid, interactionId, decision, args.feedback)
        return { ok: true, sessionId: sid, interactionId, decision }
      },
    }),
  )

  // ---------------------------------------------------------------- kimi_cancel
  disposers.push(
    ctx.tools.register({
      name: 'kimi_cancel',
      description: '停止 Kimi 会话当前正在跑的回合（并可一并取消后台任务）。只终止执行，不删除会话。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: '会话 id；省略用面板正在跟的会话' },
          includeBackground: { type: 'boolean', description: '是否连带取消后台任务，默认 true' },
        },
        additionalProperties: false,
      },
      output: {
        schema: PASSTHROUGH,
        render: (_args, v) => text(`已请求停止会话 ${v.sessionId}（include_background=${v.includeBackground}）。`),
      },
      async execute(args) {
        await hub.ensureOnline()
        const sid = String((args && args.sessionId) || hub.watchSid || hub.latestSessionId() || '')
        if (!sid) throw new KapError('没有可用的 Kimi 会话', { code: -4 })
        const includeBackground = args && args.includeBackground !== undefined ? Boolean(args.includeBackground) : true
        await hub.cancel(sid, includeBackground)
        return { ok: true, sessionId: sid, includeBackground }
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* ignore */
      }
    }
  }
}

// ---------------------------------------------------------------- renderers

function renderUsage(v) {
  const lines = []
  lines.push(`Kimi 状态：${v.online ? '在线' : '离线'}${v.version ? `（服务 v${v.version}）` : ''}`)
  if (v.origin) lines.push(`地址：${v.origin}`)
  if (v.account) {
    lines.push(
      `账号：${v.account.nickname || '(未知)'}${v.account.level ? ` · ${v.account.level}` : ''}${
        v.account.region ? ` · ${v.account.region}` : ''
      }`,
    )
  }
  if (v.windows && v.windows.length) {
    for (const w of v.windows) {
      lines.push(`${w.window === 'limit5h' ? '5 小时窗口' : '7 天窗口'}：已用 ${fmtPct(w.usedRatio)}，重置 ${fmtWhen(w.resetAt)}`)
    }
  } else {
    lines.push('额度窗口：未取到（按偏紧处理）')
  }
  lines.push(`压力档位：${v.pressure}`)
  for (const s of v.suggestions || []) lines.push(`建议：${s.text}${s.model ? `（${s.model}）` : ''}`)
  if (v.models && v.models.length) lines.push(`可用模型：${v.models.join('、')}`)
  return lines.join('\n')
}

function renderStatus(v) {
  const lines = []
  const s = v.session || {}
  lines.push(`会话 ${s.id || ''}`)
  if (s.title) lines.push(`标题：${s.title}`)
  if (s.cwd) lines.push(`目录：${s.cwd}`)
  lines.push(`活动：${s.activity} · 待交互：${s.pendingInteraction} · 上回合结果：${s.lastTurnOutcome || '-'}`)
  if (v.pending && v.pending.length) {
    for (const p of v.pending) {
      lines.push(`待审批：${p.toolName || p.kind} ${p.action || ''}（interaction ${p.interactionId}）`)
    }
  }
  for (const t of v.turns || []) {
    lines.push(`— 回合 #${t.ordinal} ${t.status || ''} ${t.outcome || ''}`.trim())
    if (t.toolCalls && t.toolCalls.length) lines.push(`  工具：${t.toolCalls.join(', ')}`)
    if (t.preview) lines.push(`  ${t.preview.replace(/\n/g, '\n  ')}`)
  }
  return lines.join('\n')
}

function renderSend(v) {
  const lines = []
  lines.push(`会话：${v.sessionId}${v.title ? `（${v.title}）` : ''}`)
  if (v.cwd) lines.push(`目录：${v.cwd}`)
  lines.push(`状态：${v.state}${v.promptId ? ` · prompt ${v.promptId}` : ''}`)
  if (v.pending && v.pending.length) {
    lines.push('需要审批（在 Kimi 协同台面板或 kimi_approve 里处理）：')
    for (const p of v.pending) lines.push(`- ${p.toolName || p.kind} ${p.action || ''} [${p.interactionId}]`)
  }
  if (v.reply) {
    lines.push(`Kimi 回复${v.outcome ? `（${v.outcome}）` : ''}：`)
    lines.push(v.reply)
  } else if (v.waited) {
    lines.push('Kimi 尚未给出最终文本。')
  }
  return lines.join('\n')
}

function renderApprove(v) {
  return `已${v.decision === 'approved' ? '批准' : v.decision === 'rejected' ? '拒绝' : '取消'}：会话 ${v.sessionId} · interaction ${v.interactionId}`
}