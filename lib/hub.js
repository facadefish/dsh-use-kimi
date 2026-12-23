/**
 * lib/hub.js — the single owner of Kimi connection state inside the DSH host process.
 *
 * Design decisions that matter:
 *
 *  1. ONE watched session. KAP's event socket subscribes per session, and the frames of a
 *     turn carry no session id on `item` / `turn` events. Watching exactly one session makes
 *     every forwarded frame unambiguous. The panel switches the watch; the tools switch it
 *     too, so a handoff from the DSH conversation immediately becomes visible in the panel.
 *
 *  2. The host never interprets the timeline. It forwards raw KAP frames over SSE and the
 *     client reduces them. That keeps this file small and means a protocol addition cannot
 *     break the host — unknown frames simply pass through.
 *
 *  3. The host does interpret list-level state (sessions / usage / models / account) because
 *     the six tools need it without a browser attached.
 *
 *  4. Reconnects are owned here with exponential backoff. A dead daemon must never spin.
 */
import { KapApi, KapError, discoverOrStart, enc, probeHealth } from './kap.js'
import { WsClient } from './ws.js'

let ridSeed = 0
const rid = () => `dsh-${Date.now().toString(36)}-${(ridSeed += 1)}`

/** Normalize a workspace path the same way on both sides of the comparison. */
function normPath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}

export class Hub {
  constructor(ctx, settings) {
    this.ctx = ctx
    this.settings = settings

    /** @type {null | {origin:string, version:string, product:string, serverId:string, pid:number}} */
    this.conn = null
    /** @type {KapApi|null} */
    this.api = null
    this.status = 'idle' // idle | connecting | online | offline | error
    this.lastError = null
    this.connecting = null
    this.backoff = 1000

    this.usage = null
    this.usageAt = 0
    this.user = null
    this.models = []
    this.modelsAt = 0
    this.sessions = []
    this.sessionsTotal = 0
    this.sessionsAt = 0
    /** Sessions pulled in with "load more" — kept across 5s first-page refreshes. */
    this.sessionsExtra = []
    this.sessionsHasMore = false
    this.sessionsToken = null
    this.moreBusy = false

    this.sse = new Map()
    this.sseSeq = 0
    this.notices = []

    this.ws = null
    this.wsOpen = false
    /** Timestamp of the last frame (including heartbeat pings) — staleness = dead link. */
    this.lastFrameAt = 0
    this.watchSid = null
    this.follow = true

    this.stopped = false
    this.pollTimer = null
    this.usageTimer = null
    this.reconnectTimer = null
    this.socketTimer = null
    this.heartbeatTimer = null
    this.healthTimer = null
    this.pollBusy = false
  }

  // ---------------------------------------------------------------- lifecycle

  start() {
    this.stopped = false
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 15000)
    this.connect().catch(() => {})
    this.schedulePoll(400)
    this.scheduleUsage(1500)
    this.scheduleHealth()
  }

  stop() {
    this.stopped = true
    for (const key of ['pollTimer', 'usageTimer', 'reconnectTimer', 'socketTimer', 'heartbeatTimer', 'healthTimer']) {
      if (this[key]) {
        clearTimeout(this[key])
        clearInterval(this[key])
        this[key] = null
      }
    }
    this.closeSocket()
    for (const [, res] of this.sse) {
      try {
        res.end()
      } catch {
        /* client already gone */
      }
    }
    this.sse.clear()
  }

  schedulePoll(delay) {
    if (this.stopped) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(async () => {
      if (this.stopped) return
      if (this.api) await this.pollSessions().catch((err) => this.onRestFailure(err))
      this.schedulePoll(this.settings.pollMs)
    }, delay)
  }

  scheduleUsage(delay) {
    if (this.stopped) return
    if (this.usageTimer) clearTimeout(this.usageTimer)
    this.usageTimer = setTimeout(async () => {
      if (this.stopped) return
      if (this.api) await this.refreshUsage().catch(() => {})
      this.scheduleUsage(60000)
    }, delay)
  }

  scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return
    const delay = Math.min(30000, this.backoff)
    this.backoff = Math.min(30000, Math.round(this.backoff * 1.8))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect({ force: true }).catch(() => {})
    }, delay)
  }

  /**
   * Health tick (every 5s). Two jobs:
   *  1. a closed socket must not leave the panel claiming 在线 — probe `/api/v1/healthz`
   *     (token-free) and either reopen the socket or mark the connection offline;
   *  2. a silently dead link (socket open, no frames for 20s) is caught by staleness.
   * Marking offline also starts re-discovery, which auto-starts the daemon when allowed.
   */
  scheduleHealth() {
    if (this.stopped) return
    this.healthTimer = setTimeout(async () => {
      this.healthTimer = null
      try {
        await this.healthTick()
      } catch {
        /* an unreachable daemon is a normal condition, never fatal */
      }
      this.scheduleHealth()
    }, 5000)
  }

  async healthTick() {
    if (this.stopped) return
    if (!this.api || !this.conn) {
      if (this.status !== 'offline' && this.status !== 'connecting' && this.status !== 'idle') {
        this.status = 'offline'
        this.emit('state', this.snapshot())
      }
      if (!this.reconnectTimer && !this.connecting) this.scheduleReconnect()
      return
    }
    const fresh = this.lastFrameAt > 0 && Date.now() - this.lastFrameAt < 20000
    if (this.wsOpen && fresh) return
    const alive = await probeHealth(this.conn.origin)
    if (alive) {
      if (!this.ws) this.openSocket()
      return
    }
    this.markOffline('Kimi 服务无响应，正在重新发现')
  }

  /** Flip to 未连接, drop the stale handle, and schedule a fresh discovery (may auto-start). */
  markOffline(reason) {
    if (this.stopped) return
    this.closeSocket()
    this.wsOpen = false
    this.api = null
    this.conn = null
    this.status = 'offline'
    this.lastError = reason
    this.emit('state', this.snapshot())
    this.scheduleReconnect()
  }

  // ---------------------------------------------------------------- connection

  get online() {
    return this.status === 'online' && Boolean(this.api)
  }

  async connect({ force = false } = {}) {
    if (this.connecting) return this.connecting
    if (this.api && !force) return this.api
    this.connecting = (async () => {
      if (this.api && force) this.api = null
      if (force) {
        // Drop any half-dead socket before attaching to the freshly discovered instance.
        this.closeSocket()
        this.wsOpen = false
        this.lastFrameAt = 0
      }
      this.status = 'connecting'
      this.emit('state', this.snapshot())
      const found = await discoverOrStart({
        autoStart: this.settings.autoStart,
        binPath: this.settings.kimiBin,
        deadlineMs: 25000,
        onSpawn: (pid) => this.notice('info', 'Kimi 服务未运行，正在后台启动', pid ? `pid ${pid}` : ''),
      })
      if (this.stopped) return null
      if (!found.inst) {
        this.status = 'offline'
        this.api = null
        this.conn = null
        this.lastError = found.spawned ? '已尝试启动 Kimi 服务，但 25 秒内没有就绪' : '未发现 Kimi Code 实例'
        this.emit('state', this.snapshot())
        this.scheduleReconnect()
        return null
      }
      const inst = found.inst
      this.conn = {
        origin: inst.origin,
        version: inst.version,
        product: inst.product,
        serverId: inst.serverId,
        pid: inst.pid,
      }
      this.api = new KapApi(inst)
      this.status = 'online'
      this.lastError = null
      this.backoff = 1000
      this.emit('state', this.snapshot())
      this.openSocket()
      await Promise.allSettled([
        this.pollSessions(),
        this.refreshUsage(),
        this.refreshModels(),
        this.refreshUser(),
      ])
      return this.api
    })()
    try {
      return await this.connecting
    } finally {
      this.connecting = null
    }
  }

  async ensureOnline() {
    if (this.api) return this.api
    const api = await this.connect()
    if (!api) throw new KapError(this.lastError || 'Kimi 服务不在线', { code: -2 })
    return api
  }

  /** REST call with one transparent re-discovery attempt on authentication failure. */
  async call(reqPath, opts = {}) {
    const api = await this.ensureOnline()
    try {
      return await api.request(reqPath, opts)
    } catch (err) {
      if (err instanceof KapError && (err.status === 401 || err.code === 401)) {
        this.api = null
        this.conn = null
        this.status = 'offline'
        this.emit('state', this.snapshot())
        const fresh = await this.connect({ force: true })
        if (fresh) return fresh.request(reqPath, opts)
      }
      throw err
    }
  }

  // ---------------------------------------------------------------- socket

  openSocket() {
    if (!this.conn || this.ws) return
    const origin = this.conn.origin.replace(/^http/, 'ws')
    const ws = new WsClient({
      url: `${origin}/api/v1/ws`,
      token: this.api ? this.api.token : '',
      onOpen: () => {
        this.wsOpen = true
        this.emit('state', this.snapshot())
        if (this.watchSid) this.sendCmd({ type: 'subscribe', request_id: rid(), session_id: this.watchSid })
      },
      onMessage: (frame) => this.onFrame(frame),
      onClose: () => {
        this.wsOpen = false
        this.ws = null
        // A dropped socket while we believe we are online means the daemon went away.
        // Say so immediately (the panel must never keep showing 在线 for a dead server),
        // then let re-discovery — and auto-start — take over.
        if (this.status === 'online') {
          this.markOffline('与 Kimi 服务的连接已断开')
          return
        }
        this.emit('state', this.snapshot())
        this.scheduleSocketReconnect()
      },
      onError: () => {},
    })
    this.ws = ws
    ws.connect()
  }

  scheduleSocketReconnect() {
    if (this.stopped || this.socketTimer || !this.api) return
    this.socketTimer = setTimeout(() => {
      this.socketTimer = null
      if (!this.stopped && this.api) this.openSocket()
    }, 2000)
  }

  closeSocket() {
    if (!this.ws) return
    const ws = this.ws
    this.ws = null
    this.wsOpen = false
    try {
      ws.close(1000)
    } catch {
      /* ignore */
    }
  }

  sendCmd(cmd) {
    if (!this.ws || !this.wsOpen) return false
    return this.ws.send(cmd)
  }

  onFrame(frame) {
    if (!frame || typeof frame !== 'object') return
    this.lastFrameAt = Date.now()
    const type = String(frame.type || '')
    if (type === 'ping') {
      this.sendCmd({ type: 'pong' })
      return
    }
    if (type === 'pong') return
    if (type === 'response') {
      if (frame.code !== 0) this.notice('warn', 'KAP 命令失败', `code=${frame.code} ${frame.msg || ''}`)
      return
    }
    if (type === 'session_event') this.applySessionEvent(frame)
    // Everything else is timeline material: forward verbatim, let the client reduce it.
    const payloadSession = frame.session_id || (frame.session && frame.session.id) || this.watchSid
    this.emit('frame', { sessionId: payloadSession || null, frame })
  }

  applySessionEvent(frame) {
    const payload = frame.payload && typeof frame.payload === 'object' ? frame.payload : frame
    const session = payload.session
    if (!session || !session.id) return
    const change = String(payload.change || '')
    const list = this.sessions
    const idx = list.findIndex((s) => s.id === session.id)
    if (change === 'deleted') {
      this.sessionsExtra = this.sessionsExtra.filter((s) => s.id !== session.id)
      if (idx >= 0) {
        this.sessions = list.filter((s) => s.id !== session.id)
        this.emit('sessions', this.sessionsPayload())
        if (this.watchSid === session.id) this.setWatch(null, { follow: this.follow })
      }
      return
    }
    if (change === 'archived') {
      this.sessionsExtra = this.sessionsExtra.filter((s) => s.id !== session.id)
      if (idx >= 0) {
        this.sessions = list.filter((s) => s.id !== session.id)
        this.emit('sessions', this.sessionsPayload())
      }
      return
    }
    if (idx >= 0) {
      const next = list.slice()
      next[idx] = { ...next[idx], ...session }
      this.sessions = next
    } else {
      this.sessions = [session, ...list]
    }
    this.sessions.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    this.emit('sessions', this.sessionsPayload())
  }

  // ---------------------------------------------------------------- cached REST state

  sessionsPayload() {
    return {
      items: this.sessions,
      total: this.sessionsTotal,
      at: this.sessionsAt,
      hasMore: this.sessionsHasMore,
    }
  }

  /** Merge a fresh first page with pages the user explicitly loaded. */
  mergeFirstPage(first) {
    const seen = new Set(first.map((s) => s.id))
    this.sessionsExtra = this.sessionsExtra.filter((s) => !seen.has(s.id))
    const merged = first.concat(this.sessionsExtra)
    merged.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    this.sessions = merged
  }

  async loadMoreSessions() {
    if (!this.api || this.moreBusy) return this.sessionsPayload()
    if (!this.sessionsHasMore) return this.sessionsPayload()
    this.moreBusy = true
    try {
      const token = this.sessionsToken ? `&page_token=${encodeURIComponent(this.sessionsToken)}` : ''
      const data = await this.api.get(
        `/api/v1/sessions?page_size=100&archived=false&sort=updated_at_desc${token}`,
      )
      const items = Array.isArray(data?.items) ? data.items : []
      const seen = new Set(this.sessions.map((s) => s.id))
      const added = items.filter((s) => !seen.has(s.id))
      this.sessionsExtra = this.sessionsExtra.concat(added)
      const merged = this.sessions.concat(added)
      merged.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
      this.sessions = merged
      this.sessionsHasMore = Boolean(data?.has_more)
      this.sessionsToken = data?.next_page_token || null
      this.emit('sessions', this.sessionsPayload())
    } finally {
      this.moreBusy = false
    }
    return this.sessionsPayload()
  }

  /**
   * Search sessions. KAP's global message search is optional (disabled on some
   * installs), so this degrades to a local filter over the loaded list.
   */
  async searchSessions(query) {
    const q = String(query || '').trim()
    if (!q) return this.sessionsPayload()
    try {
      const data = await this.call('/api/v1/search', {
        method: 'POST',
        body: { query: q, page_size: 30 },
      })
      const hits = Array.isArray(data?.items) ? data.items : []
      const ids = new Set(hits.map((h) => h.session_id || h.sessionId).filter(Boolean))
      const byId = new Map(this.sessions.map((s) => [s.id, s]))
      const items = [...ids].map((id) => byId.get(id)).filter(Boolean)
      if (items.length > 0) return { items, total: items.length, at: this.sessionsAt, hasMore: false, query: q, local: false }
    } catch {
      /* global search disabled — fall through to the local filter */
    }
    const needle = q.toLowerCase()
    const items = this.sessions.filter((s) => {
      const hay = `${s.title || ''} ${s.cwd || ''} ${typeof s.last_prompt === 'string' ? s.last_prompt : ''}`
      return hay.toLowerCase().includes(needle)
    })
    return { items, total: items.length, at: this.sessionsAt, hasMore: false, query: q, local: true }
  }

  async pollSessions() {
    if (this.pollBusy || !this.api) return
    this.pollBusy = true
    try {
      const data = await this.api.get('/api/v1/sessions?page_size=100&archived=false&sort=updated_at_desc')
      const first = Array.isArray(data?.items) ? data.items : []
      this.sessionsTotal = Number(data?.total) || first.length
      this.sessionsAt = Date.now()
      this.sessionsHasMore = Boolean(data?.has_more)
      this.sessionsToken = data?.next_page_token || null
      this.mergeFirstPage(first)
      this.emit('sessions', this.sessionsPayload())
      if (this.follow) {
        const top = this.sessions[0]
        if (top && top.id !== this.watchSid) this.setWatch(top.id, { follow: true, silent: true })
      } else if (!this.watchSid && this.sessions[0]) {
        this.setWatch(this.sessions[0].id, { follow: false, silent: true })
      }
    } finally {
      this.pollBusy = false
    }
  }

  /**
   * A failed poll is either a real API error (connection stays) or a dead socket
   * (mark offline so the health loop — and auto-start — take over).
   * KapApi maps fetch failures to code -1, which is the transport-death signal.
   */
  onRestFailure(err) {
    if (this.stopped) return
    const code = err instanceof KapError ? Number(err.code) : 0
    const status = err instanceof KapError ? Number(err.status) || 0 : 0
    if (code === -1 || (!status && !code)) {
      this.markOffline('与 Kimi 服务的连接已断开')
    }
  }

  async refreshUsage() {
    if (!this.api) return null
    const data = await this.api.get('/api/v1/oauth/usage', { timeoutMs: 15000 })
    this.usage = data
    this.usageAt = Date.now()
    this.emit('usage', { usage: data, at: this.usageAt })
    return data
  }

  async refreshModels() {
    if (!this.api) return this.models
    if (this.models.length && Date.now() - this.modelsAt < 300000) return this.models
    const data = await this.api.get('/api/v1/models', { timeoutMs: 15000 })
    this.models = Array.isArray(data?.items) ? data.items : []
    this.modelsAt = Date.now()
    this.emit('state', this.snapshot())
    return this.models
  }

  async refreshUser() {
    if (!this.api) return null
    try {
      const data = await this.api.get('/api/v1/oauth/userinfo', { timeoutMs: 15000 })
      this.user = data?.userInfo || null
      this.emit('state', this.snapshot())
    } catch {
      this.user = null
    }
    return this.user
  }

  snapshot() {
    return {
      status: this.status,
      online: this.online,
      lastError: this.lastError,
      conn: this.conn,
      wsOpen: this.wsOpen,
      watch: { sessionId: this.watchSid, follow: this.follow },
      usage: this.usage,
      usageAt: this.usageAt,
      user: this.user,
      models: this.models,
      sessions: this.sessionsPayload(),
      settings: this.settings,
      notices: this.notices.slice(-10),
      now: Date.now(),
    }
  }

  // ---------------------------------------------------------------- watch

  setWatch(sid, { follow, silent = false } = {}) {
    if (typeof follow === 'boolean') this.follow = follow
    let next = sid || null
    if (next === 'auto') {
      this.follow = true
      next = this.sessions[0] ? this.sessions[0].id : null
    }
    if (next === this.watchSid) {
      if (!silent) this.emit('watch', { sessionId: this.watchSid, follow: this.follow })
      return
    }
    const prev = this.watchSid
    this.watchSid = next
    if (this.wsOpen) {
      if (prev) this.sendCmd({ type: 'unsubscribe', request_id: rid(), session_id: prev })
      if (next) this.sendCmd({ type: 'subscribe', request_id: rid(), session_id: next })
    }
    this.emit('watch', { sessionId: this.watchSid, follow: this.follow })
    this.emit('state', this.snapshot())
  }

  // ---------------------------------------------------------------- SSE

  addSse(res) {
    this.sseSeq += 1
    const id = this.sseSeq
    this.sse.set(id, res)
    return id
  }

  removeSse(id) {
    this.sse.delete(id)
  }

  emit(event, data) {
    if (!this.sse.size) return
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const [id, res] of this.sse) {
      try {
        res.write(chunk)
      } catch {
        this.sse.delete(id)
      }
    }
  }

  heartbeat() {
    if (!this.sse.size) return
    for (const [id, res] of this.sse) {
      try {
        res.write(': ping\n\n')
      } catch {
        this.sse.delete(id)
      }
    }
  }

  notice(level, title, detail = '') {
    const notice = { level, title, detail, at: Date.now(), id: rid() }
    this.notices.push(notice)
    if (this.notices.length > 20) this.notices.shift()
    this.emit('notice', notice)
    return notice
  }

  // ---------------------------------------------------------------- domain ops

  async timeline(sid, opts = {}) {
    const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 200)
    const before = Number(opts.before)
    const page = Number.isFinite(before) && before > 0 ? `&before_ordinal=${Math.floor(before)}` : ''
    const [session, turnsData, interactions] = await Promise.all([
      this.call(`/api/v1/sessions/${enc(sid)}`),
      this.call(`/api/v1/sessions/${enc(sid)}/agents/main/turns?page_size=${limit}${page}`),
      this.call(`/api/v1/sessions/${enc(sid)}/interactions`).catch(() => ({ items: [] })),
    ])
    const turns = Array.isArray(turnsData?.turns) ? turnsData.turns.slice() : []
    turns.sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0))
    return {
      session: session || null,
      turns,
      hasMore: Boolean(turnsData?.has_more),
      minOrdinal: turns.length > 0 ? Number(turns[0].ordinal) || 0 : null,
      pending: Array.isArray(interactions?.items) ? interactions.items : [],
    }
  }

  /** Resolve a cwd to a managed workspace when one exists; otherwise let KAP use the path. */
  async resolveWorkspace(cwd) {
    const target = normPath(cwd)
    if (!target) return {}
    try {
      const data = await this.call('/api/v1/workspaces')
      const items = Array.isArray(data?.items) ? data.items : []
      const hit = items.find((w) => normPath(w.root) === target)
      if (hit && hit.kind === 'managed') return { workspace_id: hit.id }
    } catch {
      /* fall through to cwd */
    }
    return { cwd: String(cwd).replace(/\\/g, '/') }
  }

  defaultCwd() {
    if (this.settings.defaultCwd) return this.settings.defaultCwd
    try {
      const getter = this.ctx && this.ctx.workingDirectory
      if (getter && typeof getter.get === 'function') {
        const dir = getter.get()
        if (typeof dir === 'string' && dir) return dir
      }
    } catch {
      /* ignore */
    }
    try {
      return process.cwd()
    } catch {
      return ''
    }
  }

  async createSession({ cwd, title, model, permissionMode } = {}) {
    const body = {}
    const dir = cwd || this.defaultCwd()
    if (dir) Object.assign(body, await this.resolveWorkspace(dir))
    if (title) body.title = String(title)
    const mode = String(permissionMode || this.settings.defaultPermissionMode || 'manual')
    const agent = {}
    if (['manual', 'auto', 'yolo'].includes(mode)) agent.permission_mode = mode
    const useModel = model || this.settings.defaultModel
    if (useModel) agent.model = String(useModel)
    if (Object.keys(agent).length) body.agent_config = agent
    const data = await this.call('/api/v1/sessions', { method: 'POST', body })
    const session = data && data.session ? data.session : data
    if (session && session.id) this.setWatch(session.id, { follow: false })
    return session
  }

  async sendPrompt(sid, text, opts) {
    const prefix = (opts && opts.prefix) || 'ui'
    const promptId = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const data = await this.call(`/api/v1/sessions/${enc(sid)}/prompts`, {
      method: 'POST',
      body: { prompt_id: promptId, content: [{ type: 'text', text: String(text) }] },
    })
    this.setWatch(sid, { follow: false })
    return { promptId, data }
  }

  async steer(sid, text) {
    const promptId = `dsh-steer-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const data = await this.call(`/api/v1/sessions/${enc(sid)}/steer`, {
      method: 'POST',
      body: { prompt_id: promptId, content: [{ type: 'text', text: String(text) }] },
    })
    return { promptId, data }
  }

  async cancel(sid, includeBackground = true) {
    return this.call(`/api/v1/sessions/${enc(sid)}:cancel`, {
      method: 'POST',
      body: { include_background: Boolean(includeBackground) },
    })
  }

  async pendingInteractions(sid) {
    const data = await this.call(`/api/v1/sessions/${enc(sid)}/interactions`)
    return Array.isArray(data?.items) ? data.items : []
  }

  /**
   * Answer one interaction. Idempotent by interaction id: the server rejects a second answer
   * with 40902 (already ended) / 41001-41002 (expired) / 40404 (gone), which we surface as
   * "card expired" instead of retrying.
   */
  async answerInteraction(sid, interactionId, decision, feedback) {
    const body = { kind: 'approval', decision }
    if (feedback) body.feedback = String(feedback)
    try {
      return await this.call(`/api/v1/sessions/${enc(sid)}/interactions/${enc(interactionId)}`, {
        method: 'POST',
        body,
      })
    } catch (err) {
      if (err instanceof KapError && [40902, 41001, 41002, 40404].includes(err.code)) {
        const expired = new KapError('审批卡已失效（会话结束、已过期或 interaction 不存在）', {
          code: err.code,
          path: err.path,
        })
        expired.expired = true
        throw expired
      }
      throw err
    }
  }

  async sessionInfo(sid) {
    return this.call(`/api/v1/sessions/${enc(sid)}`)
  }

  async turns(sid, pageSize = 30) {
    const data = await this.call(`/api/v1/sessions/${enc(sid)}/agents/main/turns?page_size=${pageSize}`)
    const turns = Array.isArray(data?.turns) ? data.turns.slice() : []
    turns.sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0))
    return turns
  }

  async lastAssistantText(sid) {
    const turns = await this.turns(sid, 20)
    const last = turns[turns.length - 1]
    if (!last) return { text: '', ordinal: 0, outcome: '' }
    const parts = []
    for (const item of last.items || []) {
      if (item && item.type === 'assistant_message' && item.text) parts.push(item.text)
    }
    return { text: parts.join('\n\n').trim(), ordinal: last.ordinal, outcome: last.outcome || '' }
  }

  /**
   * Wait for a session to settle. `:wait` returns early on pending interactions, so approval
   * workflows do not deadlock the caller — the caller sees state "pending" and can answer.
   */
  async waitIdle(sid, { timeoutMs = 120000 } = {}) {
    const deadline = Date.now() + Math.max(1000, timeoutMs)
    for (;;) {
      const remain = deadline - Date.now()
      if (remain <= 0) return { state: 'timeout', session: null, pending: [] }
      let res
      try {
        res = await this.call(`/api/v1/sessions/${enc(sid)}:wait`, {
          method: 'POST',
          body: { timeout_ms: Math.min(15000, remain) },
          timeoutMs: Math.min(20000, remain + 5000),
        })
      } catch (err) {
        if (err instanceof KapError && err.code === 40901) continue // busy: turn is being set up
        throw err
      }
      const pending = Array.isArray(res?.pending_interactions) ? res.pending_interactions : []
      if (pending.length) return { state: 'pending', session: res?.session || null, pending }
      const activity = res?.session?.activity
      if (activity === 'idle') return { state: 'idle', session: res.session, pending: [] }
      if (res?.timed_out) continue
    }
  }

  /** Pick the most recently updated session id, used when a tool omits sessionId. */
  latestSessionId() {
    if (this.sessions.length) return this.sessions[0].id
    return this.watchSid
  }

  setSettings(patch) {
    this.settings = { ...this.settings, ...patch }
    return this.settings
  }

  // ---------------------------------------------------------------- derived usage

  /** Remaining quota ratio of the tighter window, or null when unknown. */
  usageWindows() {
    const usages = this.usage && this.usage.quota ? this.usage.quota.usages : null
    if (!usages) return []
    const out = []
    for (const key of ['limit5h', 'limit7d']) {
      const w = usages[key]
      if (!w || typeof w.usedRatio !== 'number') continue
      out.push({
        key,
        usedRatio: Math.max(0, Math.min(1, w.usedRatio)),
        remaining: Math.max(0, Math.min(1, 1 - w.usedRatio)),
        resetAt: w.resetAt || null,
      })
    }
    return out
  }

  pressure() {
    const windows = this.usageWindows()
    if (!windows.length) return { level: 'unknown', remaining: null, windows }
    const remaining = Math.min(...windows.map((w) => w.remaining))
    let level = 'critical'
    if (remaining >= 0.65) level = 'ample'
    else if (remaining >= 0.35) level = 'normal'
    else if (remaining >= 0.15) level = 'tight'
    return { level, remaining, windows }
  }

  suggestions() {
    const { level } = this.pressure()
    const names = this.models.map((m) => `${m.provider}/${m.model}`)
    const pick = (needle) => names.find((n) => n.includes(needle)) || null
    const standard = this.settings.defaultModel || pick('k3') || names[0] || ''
    const budget = pick('256k') || standard
    const fast = pick('highspeed')
    const out = []
    if (level === 'critical') {
      out.push({ tier: 'stop', text: '额度告急：先停手，等 5 小时窗口重置，或只做只读审阅。' })
    } else if (level === 'tight') {
      out.push({ tier: 'budget', model: budget, text: '额度偏紧：批量/低风险任务用 256k 或更小的模型。' })
    } else if (level === 'unknown') {
      out.push({ tier: 'budget', model: budget, text: '拿不到额度窗口：按偏紧处理，先小步试探。' })
    } else {
      out.push({ tier: 'standard', model: standard, text: '额度充足：重要任务用默认主力模型。' })
    }
    if (fast) out.push({ tier: 'avoid', model: fast, text: 'highspeed 系列是 2x 计费，默认避开。' })
    return { level, suggestions: out }
  }
}