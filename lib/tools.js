/**
 * lib/tools.js — the DSH model-facing tools of dsh-use-kimi v0.4.1 (ACP mainline).
 *
 * v0.4.1 exposes exactly six tools, all bound to the calling DSH session (`exec.agent.id`):
 *
 *   kimi_handoff   submit a NEW handoff task to Kimi, optionally wait a while
 *   kimi_followup  append a prompt to the SAME thread/ACP session as an existing task
 *   kimi_status    non-blocking status of one task, or the latest tasks of this session
 *   kimi_wait      wait for a task to settle; timeout is reported as timeout, never as failure
 *   kimi_cancel    cancel a queued/running task
 *   kimi_usage     read-only Kimi quota snapshot (via the local kimi web OAuth endpoint)
 *
 * Deliberately NOT exposed:
 *   - any permission-answering tool: Kimi permission cards are answered only through the
 *     same-origin panel UI routes, so the model can never approve Kimi's operations;
 *   - kimi_followup cannot override model/thinking/permission mode and never creates a thread;
 *     `kimi_handoff` keeps the public schema free of `kind` (follow-ups use kimi_followup).
 *
 * No @deepseek-ai/* imports on purpose (zero install-time resolution risk).
 */
const text = (value) => [{ type: 'text', text: String(value) }]
const PASSTHROUGH = { type: 'object', additionalProperties: true }

const STATUS_LABEL = {
  queued: '排队中',
  running: '进行中',
  waiting_permission: '等待授权',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

function label(status) {
  return STATUS_LABEL[status] || status || '未知'
}

function fmtUsage(usage) {
  if (!usage) return '用量：暂无数据'
  if (usage.available === false) return `用量：不可用（${usage.reason || '未检测到运行中的 kimi web 或未登录'}）`
  const parts = []
  if (usage.account && (usage.account.nickname || usage.account.level)) {
    parts.push(`账号：${[usage.account.nickname, usage.account.level].filter(Boolean).join(' / ')}`)
  }
  const windows = usage.windows || usage.limits || []
  for (const w of windows) {
    const name = w.name || w.label || w.window || '窗口'
    const ratio = typeof w.usedRatio === 'number' ? w.usedRatio : typeof w.ratio === 'number' ? w.ratio : null
    const pct = ratio === null ? '?' : `${Math.round(ratio * 100)}%`
    const reset = w.resetAt || w.resetsAt || w.resetTime
    parts.push(`${name}已用 ${pct}${reset ? `，重置 ${reset}` : ''}`)
  }
  if (usage.pressure) parts.push(`压力档：${usage.pressure}`)
  if (usage.suggestion) parts.push(`建议：${usage.suggestion}`)
  return parts.length ? parts.join('；') : JSON.stringify(usage)
}

function renderTask(task) {
  if (!task) return '（无任务）'
  const lines = []
  lines.push(`[${label(task.status)}] 任务 ${task.taskId || task.id}「${task.title || ''}」`)
  const bits = []
  if (task.attempt > 1) bits.push(`第 ${task.attempt} 次执行`)
  if (task.revision > 1) bits.push(`重发第 ${task.revision} 版（原任务 ${task.rootTaskId || ''}）`)
  if (bits.length) lines.push(`（${bits.join('，')}）`)
  if (task.status === 'waiting_permission') {
    const p = task.permission
    lines.push(`等待用户在侧栏审批：${p && p.title ? p.title : 'Kimi 请求授权（内容只在侧栏显示）'}`)
    lines.push('（模型不能代为批准；请告知用户到右侧「Kimi 协同」面板处理）')
  }
  if (task.status === 'queued' && (task.queuePosition || task.blockedByTaskId)) {
    lines.push(`排队第 ${task.queuePosition || 1} 位，等待任务 ${task.blockedByTaskId || '?'}`)
  }
  if (task.error) lines.push(`错误：${task.error}`)
  if (task.stopReason) lines.push(`结束原因：${task.stopReason}`)
  if (task.resultText) {
    lines.push('--- Kimi 结果 ---')
    lines.push(task.resultText.length > 8000 ? `${task.resultText.slice(0, 8000)}\n…（已截断）` : task.resultText)
  } else if (task.status === 'running') {
    lines.push('Kimi 仍在工作，可稍后用 kimi_status 或 kimi_wait 查询。')
  }
  return lines.join('\n')
}

function renderTaskList(data) {
  const thread = data.thread
  if (!thread) return '当前 DSH 会话还没有 Kimi 协同线程。'
  const lines = [`线程「${thread.title}」(${thread.id}) 状态：${label(thread.status)}，cwd：${thread.cwd}`]
  if (!data.tasks.length) lines.push('（还没有任务）')
  for (const t of data.tasks) {
    lines.push(`- [${label(t.status)}] ${t.taskId}「${t.title}」${t.error ? ` — ${t.error}` : ''}`)
  }
  return lines.join('\n')
}

/**
 * Model-facing rendering of a submit/wait/followup outcome. It must not hide queueing or
 * timeout facts: v0.4.1 delivered busy/queuePosition/timedOut in JSON but the renderer only
 * printed the task, so the model could read a queued follow-up as already running (Kimi
 * review S6).
 */
function renderOutcome(v) {
  if (!v || typeof v !== 'object') return String(v || '')
  const task = v.task || v
  const lines = []
  if (v.timedOut) lines.push('等待超时：Kimi 仍在工作或结果尚未返回，不是失败。')
  // Queue facts must come from the task's CURRENT status after any wait (Kimi round-2 S1):
  // a queued follow-up that started running during the wait is no longer "not started".
  if (task && task.status === 'queued') {
    const position = v.queuePosition || task.queuePosition || 1
    const blocker = v.blockedByTaskId || task.blockedByTaskId || '?'
    lines.push(`线程正忙：任务已排队（第 ${position} 位，等待任务 ${blocker}），尚未开始执行。`)
  }
  lines.push(renderTask(task))
  if (v.note && !v.timedOut && !v.busy) lines.push(v.note)
  return lines.join('\n')
}

function timeouts(raw, fallbackSec, maxSec) {
  const n = Number(raw)
  const sec = Number.isFinite(n) && n > 0 ? n : fallbackSec
  return Math.round(Math.min(sec, maxSec) * 1000)
}

export function registerTools(ctx, manager) {
  const disposers = []

  // ------------------------------------------------------------------ kimi_handoff
  disposers.push(
    ctx.tools.register({
      name: 'kimi_handoff',
      description:
        '把一项任务（评审方案、验收成果、排查问题等）交给 Kimi Code 执行，写入右侧「Kimi 协同」面板当前 DSH 会话的线程。'
        + '默认异步：立即返回任务 id，你可以继续做别的事，再用 kimi_wait / kimi_status 取回结果。'
        + '可选 wait（秒）：原地等待最多这么多秒后返回（超时会如实说明“仍在等待”，不是失败）。'
        + 'Kimi 若需要审批操作，会出现在侧栏由用户决定，模型无法代批。'
        + '要在同一线程继续追问已有任务，请改用 kimi_followup（本工具只创建新交办任务）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '任务短标题（展示在协同清单上）' },
          prompt: { type: 'string', description: '交给 Kimi 的完整任务内容' },
          context: { type: 'string', description: '可选：相关文件路径、前面的结论、约束等上下文' },
          model: { type: 'string', description: '可选：覆盖模型（默认用设置）' },
          thinking: { type: 'string', description: '可选：覆盖思考深度（默认用设置）' },
          wait: { type: 'number', description: '可选：原地等待秒数（0 表示不等待，默认 0，上限 900）' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderOutcome(v)) },
      async execute(args, exec) {
        const dshSessionId = exec && exec.agent && exec.agent.id
        if (!dshSessionId) throw new Error('缺少 DSH 会话上下文')
        const { task, thread } = manager.submitTask(dshSessionId, {
          title: args && args.title,
          prompt: args && args.prompt,
          context: args && args.context,
          kind: 'handoff',
          model: args && args.model,
          thinking: args && args.thinking,
          source: 'agent',
        })
        manager.selectThread(dshSessionId, thread.id)
        const waitMs = timeouts(args && args.wait, 0, 900)
        let waited = null
        if (waitMs > 0) {
          waited = await manager.waitTaskForTool(dshSessionId, task.id, waitMs, { modelFacing: true })
          return {
            threadId: thread.id,
            status: waited.task && waited.task.status,
            task: waited.task,
            timedOut: waited.timedOut,
            busy: waited.busy === true,
            blockedByTaskId: waited.blockedByTaskId ?? null,
            queuePosition: waited.queuePosition || 0,
            note: waited.timedOut
              ? '等待超时：Kimi 仍在工作或结果尚未返回，不是失败。稍后用 kimi_wait / kimi_status 查询同一任务 id。'
              : undefined,
          }
        }
        const view = manager.getTaskView(dshSessionId, task.id, { modelFacing: true })
        const queued = view.status === 'queued'
        return {
          threadId: thread.id,
          status: view.status,
          task: view,
          busy: queued,
          blockedByTaskId: queued ? (view.blockedByTaskId ?? null) : null,
          queuePosition: queued ? (view.queuePosition || 1) : 0,
          note: queued
            ? `线程正忙，任务已排队（第 ${view.queuePosition || 1} 位，等待任务 ${view.blockedByTaskId || '?'}）；用 kimi_status / kimi_wait 查询任务 id。`
            : '任务已提交，可在右侧「Kimi 协同」面板查看进度；用 kimi_wait(任务id) 取回结果。',
        }
      },
    }),
  )

  // ------------------------------------------------------------------ kimi_followup
  disposers.push(
    ctx.tools.register({
      name: 'kimi_followup',
      description:
        '在已有的 Kimi 协同任务所在线程继续追问（同一线程、同一 ACP 会话，适合“补充一点”“再检查一下”“按这个意见修改”）。'
        + '必填 taskId（kimi_handoff 返回的任务 id）与 prompt；只在该任务所属的当前 DSH 会话线程内追加，不会新建线程，也不能覆盖模型/思考/权限模式。'
        + '若该线程正忙（进行中/排队/等待授权），追问会排在队尾并立即返回 status="queued"、busy=true、blockedByTaskId、queuePosition，而不是失败。'
        + '可选 wait（秒）：原地等待最多这么久；超时 timedOut=true 且不会取消任务。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '已有任务的 id（来自 kimi_handoff 或 kimi_status）' },
          prompt: { type: 'string', description: '要追加给 Kimi 的追问内容' },
          title: { type: 'string', description: '可选：追问短标题（默认由内容生成）' },
          wait: { type: 'number', description: '可选：原地等待秒数（0 表示不等待，默认 0，上限 900）' },
        },
        required: ['taskId', 'prompt'],
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(renderOutcome(v)) },
      async execute(args, exec) {
        const dshSessionId = exec && exec.agent && exec.agent.id
        if (!dshSessionId) throw new Error('缺少 DSH 会话上下文')
        const taskId = args && typeof args.taskId === 'string' ? args.taskId.trim() : ''
        if (!taskId) throw new Error('taskId 必填')
        const { task, thread, status } = manager.followupTask(dshSessionId, {
          taskId,
          prompt: args && args.prompt,
          title: args && args.title,
        })
        manager.selectThread(dshSessionId, thread.id)
        const waitMs = timeouts(args && args.wait, 0, 900)
        if (waitMs > 0) {
          const waited = await manager.waitTaskForTool(dshSessionId, task.id, waitMs, { modelFacing: true })
          return {
            threadId: thread.id,
            status: (waited.task && waited.task.status) || status,
            task: waited.task,
            timedOut: waited.timedOut,
            busy: waited.busy === true,
            blockedByTaskId: waited.blockedByTaskId ?? null,
            queuePosition: waited.queuePosition || 0,
            note: waited.timedOut
              ? '等待超时：Kimi 仍在工作或结果尚未返回，不是失败。稍后用 kimi_wait / kimi_status 查询同一任务 id。'
              : undefined,
          }
        }
        const view = manager.getTaskView(dshSessionId, task.id, { modelFacing: true })
        const queued = view.status === 'queued'
        return {
          threadId: thread.id,
          status: view.status,
          task: view,
          busy: queued,
          blockedByTaskId: queued ? (view.blockedByTaskId ?? null) : null,
          queuePosition: queued ? (view.queuePosition || 1) : 0,
          note: queued
            ? `线程正忙，任务已排队（第 ${view.queuePosition || 1} 位，等待任务 ${view.blockedByTaskId || '?'}）；用 kimi_status / kimi_wait 查询任务 id。`
            : '追问已追加到原线程，可在右侧「Kimi 协同」面板查看进度；用 kimi_wait(任务id) 取回结果。',
        }
      },
    }),
  )

  // ------------------------------------------------------------------ kimi_status
  disposers.push(
    ctx.tools.register({
      name: 'kimi_status',
      description:
        '非阻塞查询 Kimi 任务状态。传 taskId 查指定任务（含结果摘要/错误/等待授权）；不传则列出本 DSH 会话当前线程最近的几个任务。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '可选：任务 id（kimi_handoff 返回的 id）' },
          limit: { type: 'number', description: '可选：不传 taskId 时列出最近任务数（默认 5，上限 50）' },
        },
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(v.task ? renderTask(v.task) : renderTaskList(v)) },
      async execute(args, exec) {
        const dshSessionId = exec && exec.agent && exec.agent.id
        if (!dshSessionId) throw new Error('缺少 DSH 会话上下文')
        const taskId = args && typeof args.taskId === 'string' ? args.taskId.trim() : ''
        if (taskId) {
          const task = manager.getTaskView(dshSessionId, taskId, { modelFacing: true })
          if (!task) throw new Error(`任务不存在：${taskId}`)
          return { task }
        }
        const limit = Math.max(1, Math.min(50, Number(args && args.limit) || 5))
        const data = manager.listTaskViews(dshSessionId, { limit, modelFacing: true })
        return { thread: data.thread, tasks: data.tasks }
      },
    }),
  )

  // ------------------------------------------------------------------ kimi_wait
  disposers.push(
    ctx.tools.register({
      name: 'kimi_wait',
      description:
        '等待 Kimi 任务结束并返回结果。最多等待 timeoutSeconds（默认 300，上限 900）。'
        + '返回中 status/timedOut 明确区分：已完成（completed）、仍在工作超时（timedOut=true，不是失败）、失败/取消/中断（带 error）、等待授权（waiting_permission，需要用户到侧栏处理）。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '任务 id' },
          timeoutSeconds: { type: 'number', description: '可选：最长等待秒数（默认 300，上限 900）' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: {
        schema: PASSTHROUGH,
        render: (_args, v) => text(renderOutcome(v)),
      },
      async execute(args, exec) {
        const dshSessionId = exec && exec.agent && exec.agent.id
        if (!dshSessionId) throw new Error('缺少 DSH 会话上下文')
        const taskId = args && typeof args.taskId === 'string' ? args.taskId.trim() : ''
        if (!taskId) throw new Error('taskId 必填')
        const ms = timeouts(args && args.timeoutSeconds, 300, 900)
        const waited = await manager.waitTaskForTool(dshSessionId, taskId, ms, { modelFacing: true })
        return {
          ...waited,
          note: waited.timedOut
            ? '等待超时：Kimi 仍在工作或结果尚未返回，不是失败。稍后用 kimi_wait / kimi_status 查询同一任务 id。'
            : undefined,
        }
      },
    }),
  )

  // ------------------------------------------------------------------ kimi_cancel
  disposers.push(
    ctx.tools.register({
      name: 'kimi_cancel',
      description: '取消一个排队中或进行中的 Kimi 任务；若 Kimi 正等待审批，也会按“取消”结束该请求。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string', description: '任务 id' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(v.task ? renderTask(v.task) : '已请求取消') },
      async execute(args, exec) {
        const dshSessionId = exec && exec.agent && exec.agent.id
        if (!dshSessionId) throw new Error('缺少 DSH 会话上下文')
        const taskId = args && typeof args.taskId === 'string' ? args.taskId.trim() : ''
        if (!taskId) throw new Error('taskId 必填')
        const result = manager.cancelTask(dshSessionId, taskId)
        return { ...result, task: manager.getTaskView(dshSessionId, taskId, { modelFacing: true }) }
      },
    }),
  )

  // ------------------------------------------------------------------ kimi_usage
  disposers.push(
    ctx.tools.register({
      name: 'kimi_usage',
      description:
        '只读查看 Kimi Code 的额度与用量（5 小时/7 天窗口、重置时间、压力档位与建议）。'
        + '数据来自本机运行中的 kimi web 的只读 OAuth 接口；没有运行中的 kimi web 或未登录时返回 available=false，不会自动拉起或登录。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: PASSTHROUGH, render: (_args, v) => text(fmtUsage(v.usage || v)) },
      async execute() {
        const usage = await manager.getUsage({ refresh: true })
        return { usage }
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        /* ignore */
      }
    }
  }
}
