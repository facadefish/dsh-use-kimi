/**
 * lib/routes.js — the same-origin HTTP surface consumed by the panel: /kimi/api/*
 *
 * The browser half never sees the KAP token; it only ever talks to these routes. Every route
 * exists because the panel needs it, nothing is exposed "just in case".
 *
 *   GET  /kimi/api/state                        full snapshot (connection, usage, sessions, settings)
 *   GET  /kimi/api/events                       Server-Sent Events: state|sessions|usage|frame|watch|notice
 *   POST /kimi/api/connect                      {force?} re-run discovery
 *   POST /kimi/api/refresh                      re-poll sessions + usage now
 *   POST /kimi/api/watch                        {sessionId|"auto"} choose the single watched session
 *   GET  /kimi/api/sessions                     session list (archived=false)
 *   GET  /kimi/api/sessions/<sid>/timeline      turns + session + pending interactions
 *   POST /kimi/api/sessions                     create session {cwd,title,model,permissionMode}
 *   POST /kimi/api/sessions/<sid>/prompt        send text
 *   POST /kimi/api/sessions/<sid>/steer         steer the running turn
 *   POST /kimi/api/sessions/<sid>/cancel        stop the turn
 *   POST /kimi/api/sessions/<sid>/approval      {interactionId, decision, feedback?}
 *   GET|POST /kimi/api/settings                 read/update panel settings
 */
import { KapError } from './kap.js'
import { updateSettings, loadSettings } from './settings.js'

const PREFIX = '/kimi/api'
const MAX_BODY = 1024 * 1024

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function fail(res, err) {
  if (err instanceof KapError) {
    const status = err.expired ? 409 : err.code === -1 ? 502 : 400
    sendJson(res, status, { error: err.message, code: err.code })
    return
  }
  sendJson(res, 500, { error: err && err.message ? err.message : String(err) })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new KapError('请求体过大', { code: -3 }))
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
        reject(new KapError('请求体不是合法 JSON', { code: -3 }))
      }
    })
    req.on('error', reject)
  })
}

/** Reject cross-site requests: the panel is same-origin, so an Origin header must match Host. */
function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true // curl / internal fetch
  try {
    const host = req.headers.host
    return new URL(origin).host === host
  } catch {
    return false
  }
}

async function route(ctx, hub, req, res) {
  if (!sameOrigin(req)) {
    sendJson(res, 403, { error: 'cross-origin request rejected' })
    return
  }
  const url = new URL(String(req.url || '/'), 'http://localhost')
  const sub = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname
  const seg = sub.split('/').filter(Boolean).map(decodeURIComponent)
  const method = String(req.method || 'GET').toUpperCase()

  // ---- state & stream ------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'state') {
    sendJson(res, 200, hub.snapshot())
    return
  }

  if (method === 'GET' && seg.length === 1 && seg[0] === 'events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 3000\n\n')
    const id = hub.addSse(res)
    res.write(`event: state\ndata: ${JSON.stringify(hub.snapshot())}\n\n`)
    const cleanup = () => hub.removeSse(id)
    req.on('close', cleanup)
    req.on('error', cleanup)
    // The interval that keeps the stream alive is owned by the hub (single timer for all clients).
    return
  }

  // ---- connection ----------------------------------------------------------
  if (method === 'POST' && seg.length === 1 && seg[0] === 'connect') {
    const body = await readBody(req)
    const api = await hub.connect({ force: Boolean(body.force) })
    sendJson(res, 200, { ok: Boolean(api), state: hub.snapshot() })
    return
  }

  if (method === 'POST' && seg.length === 1 && seg[0] === 'refresh') {
    await Promise.allSettled([hub.pollSessions(), hub.refreshUsage(), hub.refreshUser()])
    sendJson(res, 200, { ok: true, state: hub.snapshot() })
    return
  }

  // ---- watch ---------------------------------------------------------------
  if (method === 'POST' && seg.length === 1 && seg[0] === 'watch') {
    const body = await readBody(req)
    const target = body.sessionId === 'auto' || body.sessionId === undefined ? 'auto' : String(body.sessionId)
    hub.setWatch(target, { follow: target === 'auto' })
    sendJson(res, 200, { ok: true, watch: { sessionId: hub.watchSid, follow: hub.follow } })
    return
  }

  // ---- sessions ------------------------------------------------------------
  if (method === 'GET' && seg.length === 1 && seg[0] === 'sessions') {
    const q = url.searchParams.get('q')
    if (q) {
      sendJson(res, 200, await hub.searchSessions(q))
      return
    }
    await hub.pollSessions().catch(() => {})
    sendJson(res, 200, hub.sessionsPayload())
    return
  }

  if (method === 'POST' && seg.length === 2 && seg[0] === 'sessions' && seg[1] === 'more') {
    sendJson(res, 200, await hub.loadMoreSessions())
    return
  }

  if (method === 'POST' && seg.length === 1 && seg[0] === 'sessions') {
    const body = await readBody(req)
    const session = await hub.createSession({
      cwd: body.cwd,
      title: body.title,
      model: body.model,
      permissionMode: body.permissionMode,
    })
    await hub.pollSessions().catch(() => {})
    sendJson(res, 200, { ok: true, session })
    return
  }

  if (seg.length === 3 && seg[0] === 'sessions' && seg[2] === 'timeline' && method === 'GET') {
    const before = Number(url.searchParams.get('before'))
    sendJson(res, 200, await hub.timeline(seg[1], { before: Number.isFinite(before) ? before : 0 }))
    return
  }

  if (seg.length === 3 && seg[0] === 'sessions' && method === 'POST') {
    const sid = seg[1]
    const action = seg[2]
    const body = await readBody(req)
    if (action === 'prompt') {
      if (!String(body.text || '').trim()) throw new KapError('text 不能为空', { code: -3 })
      const out = await hub.sendPrompt(sid, body.text)
      sendJson(res, 200, { ok: true, ...out })
      return
    }
    if (action === 'steer') {
      if (!String(body.text || '').trim()) throw new KapError('text 不能为空', { code: -3 })
      const out = await hub.steer(sid, body.text)
      sendJson(res, 200, { ok: true, ...out })
      return
    }
    if (action === 'cancel') {
      await hub.cancel(sid, body.includeBackground !== false)
      sendJson(res, 200, { ok: true })
      return
    }
    if (action === 'approval') {
      const interactionId = String(body.interactionId || '')
      const decision = String(body.decision || '')
      if (!interactionId) throw new KapError('interactionId 必填', { code: -3 })
      if (!['approved', 'rejected', 'cancelled'].includes(decision)) {
        throw new KapError('decision 必须是 approved / rejected / cancelled', { code: -3 })
      }
      const out = await hub.answerInteraction(sid, interactionId, decision, body.feedback)
      sendJson(res, 200, { ok: true, result: out })
      return
    }
    sendJson(res, 404, { error: `unknown action: ${action}` })
    return
  }

  // ---- settings ------------------------------------------------------------
  if (seg.length === 1 && seg[0] === 'settings') {
    if (method === 'GET') {
      sendJson(res, 200, { settings: loadSettings() })
      return
    }
    if (method === 'POST') {
      const body = await readBody(req)
      const settings = updateSettings(body)
      hub.setSettings(settings)
      // poll interval changed -> restart the loop with the new cadence
      hub.schedulePoll(200)
      sendJson(res, 200, { ok: true, settings })
      return
    }
  }

  sendJson(res, 404, { error: `unknown route: ${method} ${url.pathname}` })
}

/**
 * Register the prefix route. A duplicate prefix would break the whole plugin tree, so the
 * caller gets a disposer and index.js registers it inside ctx.effect (automatic cleanup).
 */
export function registerRoutes(ctx, hub) {
  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: async (req, res) => {
      try {
        await route(ctx, hub, req, res)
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