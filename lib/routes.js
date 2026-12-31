/**
 * lib/routes.js — same-origin HTTP surface for the Kimi collaboration panel: /kimi/api/*
 *
 * The browser never sees a Kimi token and never talks to `kimi acp` directly. Every route
 * exists because the side panel or its settings dialog needs it, nothing is exposed "just in
 * case". All state-changing routes take the DSH session id (`sessionId`) so threads and
 * tasks stay bound to the DSH conversation that asked for them.
 *
 *   GET  /kimi/api/state                          snapshot for one DSH session
 *   GET  /kimi/api/events                         SSE stream (state/task/thread/delta/...)
 *   GET  /kimi/api/usage?refresh=1                read-only Kimi usage snapshot
 *   GET  /kimi/api/selfcheck                      read-only diagnostics report
 *   GET  /kimi/api/kap/status                     opt-in KAP availability (never starts Kimi Web)
 *   GET  /kimi/api/kap/sessions                   list local KAP sessions (only when enabled)
 *   POST /kimi/api/kap/import                     import one KAP session as a new thread (session/load)
 *   POST /kimi/api/settings                       {patch} update plugin settings
 *   POST /kimi/api/threads                        create a thread
 *   POST /kimi/api/threads/<id>/select|rename|delete|config
 *   GET  /kimi/api/tasks                          list tasks of the active thread
 *   GET  /kimi/api/tasks/<id>                     one task view
 *   POST /kimi/api/tasks                          submit a task (handoff/followup)
 *   POST /kimi/api/tasks/<id>/cancel|retry|resend
 *   GET  /kimi/api/permissions                    pending permission cards
 *   POST /kimi/api/permissions/<id>/resolve       {sessionId, optionId?|outcome?}
 *
 * Kimi permission cards are answered ONLY through these same-origin UI routes: there is
 * deliberately no model tool that can approve a Kimi operation.
 */
const PREFIX = '/kimi/api'
import { runSelfcheck } from './selfcheck.js'

const MAX_BODY = 1024 * 1024

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

/**
 * Whitelist the structured error details sent to the browser (Kimi review S5). Only the
 * config failure shape (expected / actual / rollback) is allowed through; anything attached
 * to other errors — paths, prompts, stack internals — never reaches the client.
 */
function safeConfigDetails(details) {
  if (!details || typeof details !== 'object' || details.kind !== 'config') return undefined
  const config = (value) => (value && typeof value === 'object'
    ? {
        model: value.model === undefined || value.model === null ? null : String(value.model),
        thinking: value.thinking === undefined || value.thinking === null ? null : String(value.thinking),
        mode: value.mode === undefined || value.mode === null ? null : String(value.mode),
      }
    : null)
  const rollback = details.rollback && typeof details.rollback === 'object' ? details.rollback : {}
  return {
    kind: 'config',
    expected: config(details.expected),
    actual: config(details.actual),
    rollback: {
      attempted: Boolean(rollback.attempted),
      ok: Boolean(rollback.ok),
      error: rollback.error === undefined || rollback.error === null ? null : String(rollback.error),
    },
  }
}

function safeKapDetails(details) {
  if (!details || typeof details !== 'object' || details.kind !== 'kap') return undefined
  return { kind: 'kap', reason: details.reason === 'disabled' ? 'disabled' : 'unavailable' }
}

function fail(res, err) {
  const payload = { error: err && err.message ? err.message : String(err) }
  const details = safeConfigDetails(err && err.details)
  if (details) payload.details = details
  const kap = safeKapDetails(err && err.details)
  if (kap) payload.details = kap
  sendJson(res, 400, payload)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Reject cross-site requests. State-changing calls MUST carry an Origin matching Host:
 * browsers always send Origin on same-origin POST, while a forged/automated non-browser
 * caller (model shell, other local process) normally cannot supply it without reading the panel.
 * Safe GET requests (state/events/usage) may omit Origin (EventSource, same-tab navigation).
 */
function sameOrigin(req) {
  const method = String(req.method || 'GET').toUpperCase()
  const origin = req.headers.origin
  if (!origin) return method === 'GET' || method === 'HEAD'
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function requireSessionId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) throw new Error('sessionId 必填')
  if (id.length > 200) throw new Error('sessionId 过长')
  return id
}

function optionalNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

async function route(ctx, manager, req, res) {
  if (!sameOrigin(req)) {
    sendJson(res, 403, { error: 'cross-origin request rejected' })
    return
  }
  const url = new URL(String(req.url || '/'), 'http://localhost')
  const sub = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname
  const seg = sub.split('/').filter(Boolean).map(decodeURIComponent)
  const method = String(req.method || 'GET').toUpperCase()
  const qs = (name) => url.searchParams.get(name)

  // ---- state & stream ------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'state') {
    const sessionId = requireSessionId(qs('sessionId'))
    sendJson(res, 200, { ok: true, ...manager.state(sessionId, { threadId: qs('threadId') || undefined }) })
    return
  }

  if (method === 'GET' && seg.length === 1 && seg[0] === 'events') {
    // The stream is session-scoped: without a sessionId the request is refused
    // instead of fanning out every session's task/delta/permission events.
    const sessionId = requireSessionId(qs('sessionId'))
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 3000\n\n')
    const { unsubscribe, token } = manager.addSubscriber(res, sessionId)
    // The approval token is random per SSE connection and bound to this sessionId. It is
    // disclosed to whoever can open this same-origin stream with DSH Web credentials, so it
    // stops cross-site posts, cross-session submissions and model tools approving directly,
    // but it is not a separate user-identity check (documented trust boundary).
    try {
      res.write(`data: ${JSON.stringify({ type: 'panel-token', token })}\n\n`)
    } catch {
      /* ignore */
    }
    try {
      res.write(`data: ${JSON.stringify({ type: 'state', ...manager.state(sessionId) })}\n\n`)
    } catch {
      /* ignore */
    }
    const cleanup = () => unsubscribe()
    req.on('close', cleanup)
    req.on('error', cleanup)
    return
  }

  // ---- usage ---------------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'usage') {
    const snapshot = await manager.getUsage({ refresh: qs('refresh') === '1' })
    sendJson(res, 200, { ok: true, usage: snapshot })
    return
  }

  // ---- self-check ----------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'selfcheck') {
    const report = await runSelfcheck({ ctx, manager })
    sendJson(res, 200, { ok: true, report })
    return
  }

  // ---- opt-in KAP import ---------------------------------------------------
  if (seg.length === 2 && seg[0] === 'kap') {
    const sessionId = requireSessionId(method === 'GET' ? qs('sessionId') : '')
    if (method === 'GET' && seg[1] === 'status') {
      sendJson(res, 200, { ok: true, kap: await manager.kapStatus() })
      return
    }
    if (method === 'GET' && seg[1] === 'sessions') {
      const sessions = await manager.listKapSessions(sessionId, { limit: optionalNumber(qs('limit')) || 50 })
      sendJson(res, 200, { ok: true, sessions })
      return
    }
  }

  if (method === 'POST' && seg.length === 2 && seg[0] === 'kap' && seg[1] === 'import') {
    const body = await readBody(req)
    const sessionId = requireSessionId(body.sessionId)
    const result = await manager.importKapThread(sessionId, { kapSessionId: body.kapSessionId })
    sendJson(res, 200, { ok: true, ...result, state: manager.state(sessionId, { threadId: result.thread.id }) })
    return
  }

  // ---- settings ------------------------------------------------------------
  if (seg.length === 1 && seg[0] === 'settings') {
    if (method === 'GET') {
      sendJson(res, 200, { ok: true, settings: manager.getSettings() })
      return
    }
    if (method === 'POST') {
      const body = await readBody(req)
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求体必须是对象')
      const settings = manager.updateSettings(body)
      sendJson(res, 200, { ok: true, settings })
      return
    }
  }

  // ---- threads -------------------------------------------------------------
  if (method === 'POST' && seg.length === 1 && seg[0] === 'threads') {
    const body = await readBody(req)
    const sessionId = requireSessionId(body.sessionId)
    const thread = manager.createThread(sessionId, {
      title: body.title,
      cwd: body.cwd,
      model: body.model,
      thinking: body.thinking,
      mode: body.mode,
    })
    sendJson(res, 200, { ok: true, thread, state: manager.state(sessionId, { threadId: thread.id }) })
    return
  }

  if (seg.length === 3 && seg[0] === 'threads' && method === 'POST') {
    const threadId = seg[1]
    const action = seg[2]
    const body = await readBody(req)
    const sessionId = requireSessionId(body.sessionId)
    if (action === 'select') {
      manager.selectThread(sessionId, threadId)
      sendJson(res, 200, { ok: true, state: manager.state(sessionId, { threadId }) })
      return
    }
    if (action === 'rename') {
      const thread = manager.renameThread(sessionId, threadId, body.title)
      sendJson(res, 200, { ok: true, thread, state: manager.state(sessionId, { threadId }) })
      return
    }
    if (action === 'delete') {
      const state = await manager.deleteThread(sessionId, threadId)
      sendJson(res, 200, { ok: true, state })
      return
    }
    if (action === 'config') {
      const thread = await manager.updateThreadConfig(sessionId, {
        threadId,
        model: body.model,
        thinking: body.thinking,
        mode: body.mode,
      })
      sendJson(res, 200, { ok: true, thread, state: manager.state(sessionId, { threadId }) })
      return
    }
  }

  if (method === 'GET' && seg.length === 3 && seg[0] === 'threads' && seg[2] === 'replay') {
    const sessionId = requireSessionId(qs('sessionId'))
    const replay = manager.getThreadReplay(sessionId, seg[1])
    sendJson(res, 200, { ok: true, replay })
    return
  }

  // ---- tasks ---------------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'tasks') {
    const sessionId = requireSessionId(qs('sessionId'))
    const limit = optionalNumber(qs('limit')) || 20
    sendJson(res, 200, { ok: true, ...manager.listTaskViews(sessionId, { threadId: qs('threadId') || undefined, limit }) })
    return
  }

  if (method === 'GET' && seg.length === 2 && seg[0] === 'tasks') {
    const sessionId = requireSessionId(qs('sessionId'))
    const task = manager.getTaskView(sessionId, seg[1])
    if (!task) throw new Error('任务不存在')
    sendJson(res, 200, { ok: true, task })
    return
  }

  if (method === 'POST' && seg.length === 1 && seg[0] === 'tasks') {
    const body = await readBody(req)
    const sessionId = requireSessionId(body.sessionId)
    const { task, thread } = manager.submitTask(sessionId, {
      prompt: body.prompt,
      title: body.title,
      context: body.context,
      kind: body.kind,
      threadId: body.threadId,
      model: body.model,
      thinking: body.thinking,
      mode: body.mode,
      source: body.source === 'panel' ? 'panel' : body.source === 'user' ? 'user' : 'panel',
    })
    sendJson(res, 200, {
      ok: true,
      task: manager.getTaskView(sessionId, task.id),
      threadId: thread.id,
    })
    return
  }

  if (seg.length === 3 && seg[0] === 'tasks' && method === 'POST') {
    const taskId = seg[1]
    const action = seg[2]
    const body = await readBody(req)
    const sessionId = requireSessionId(body.sessionId)
    if (action === 'cancel') {
      const result = manager.cancelTask(sessionId, taskId)
      sendJson(res, 200, { ok: true, ...result, task: manager.getTaskView(sessionId, taskId) })
      return
    }
    if (action === 'retry') {
      const { task, thread } = manager.retryTask(sessionId, taskId)
      sendJson(res, 200, { ok: true, taskId: task.id, threadId: thread.id })
      return
    }
    if (action === 'resend') {
      const { task, thread } = manager.resendTask(sessionId, taskId, {
        prompt: body.prompt,
        title: body.title,
        context: body.context,
        model: body.model,
        thinking: body.thinking,
        mode: body.mode,
      })
      sendJson(res, 200, { ok: true, task: manager.getTaskView(sessionId, task.id), threadId: thread.id })
      return
    }
  }

  // ---- permissions ---------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'permissions') {
    const sessionId = requireSessionId(qs('sessionId'))
    sendJson(res, 200, { ok: true, permissions: manager.pendingPermissionList(sessionId) })
    return
  }

  if (method === 'POST' && seg.length === 3 && seg[0] === 'permissions' && seg[2] === 'resolve') {
    const permissionId = seg[1]
    const body = await readBody(req)
    const sessionId = requireSessionId(body.sessionId)
    const panelToken = req.headers['x-kimi-panel-token']
    if (!manager.hasPanelToken(sessionId, Array.isArray(panelToken) ? panelToken[0] : panelToken)) {
      sendJson(res, 403, { error: '审批只能由当前会话的侧栏面板发起' })
      return
    }
    const optionId = typeof body.optionId === 'string' ? body.optionId : undefined
    const outcome = typeof body.outcome === 'string' ? body.outcome : undefined
    const result = manager.resolvePermission(sessionId, permissionId, { optionId, outcome })
    sendJson(res, 200, {
      ok: true,
      task: manager.getTaskView(sessionId, result.task.id),
      threadId: result.thread.id,
    })
    return
  }

  sendJson(res, 404, { error: `unknown route: ${method} ${url.pathname}` })
}

/**
 * Register the prefix route. A duplicate prefix would break the whole plugin tree, so the
 * caller gets a disposer and index.js registers it inside ctx.effect (automatic cleanup).
 */
export function registerRoutes(ctx, manager) {
  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: async (req, res) => {
      try {
        await route(ctx, manager, req, res)
      } catch (err) {
        if (!res.headersSent) fail(res, err)
        else {
          try {
            res.end()
          } catch {
            /* ignore */
          }
        }
      }
    },
  })
  return () => {
    try {
      dispose()
    } catch {
      /* already gone */
    }
  }
}
