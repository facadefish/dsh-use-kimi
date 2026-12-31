/**
 * lib/manager.js — the dsh-use-kimi collaboration host.
 *
 * Responsibility boundary (why this file exists):
 *   - One DSH session (DSH Web's session id) owns a persisted set of "collab threads".
 *   - Each thread maps to ONE Kimi ACP session (`kimi acp` speaking ACP over stdio) so Kimi
 *     gets full file / shell / plan tools inside the thread's verified working directory.
 *   - Tasks inside a thread run strictly one at a time (ACP has no parallel prompts in one
 *     session), so every task is persisted with its own status / attempts / result.
 *   - Permissions (Kimi `session/request_permission`) are parked on the task itself, surfaced
 *     to the side panel, and must be answered explicitly; they are never auto-approved.
 *   - Quota is a read-only KAP poll (lib/usage.js); this module never starts `kimi web`.
 *
 * What this module does NOT do: HTTP parsing (lib/routes.js), DSH tool registration
 * (lib/tools.js), UI rendering (client.js). Those are thin adapters over this API.
 *
 * Safety invariants enforced here before any prompt is sent to Kimi:
 *   1. thread cwd was validated when the thread was created (existing directory);
 *   2. the ACP session must expose a manual-approval mode (`default`) in its config options;
 *   3. the requested mode is applied through `session/set_mode` and READ BACK through
 *      `session/set_config_option`; a mismatch fails the task BEFORE a prompt is sent
 *      (fail closed — never run a turn in an unverified approval mode);
 *   4. model / thinking selections are validated against the advertised option lists and
 *      read back the same way.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { AcpClient } from './acp.js'
import { UsageService } from './usage.js'
import { ACP_MODES, THINKING_LEVELS, loadSettings, updateSettings } from './settings.js'
import { KapApi, KapError, discover as discoverKap } from './kap.js'
import * as threads from './threads.js'

const MAX_STATE_TASKS = 80
const MAX_PROMPT_CHARS = 200_000
const CANCEL_GRACE_MS = 15_000
const CANCEL_WAIT_FOR_UPDATE = 1
/** Display-only cap for KAP replay: the ACP session itself keeps the full context. */
const MAX_REPLAY_ITEMS = 400
const MAX_REPLAY_TEXT_CHARS = 60_000
const MAX_REPLAY_SERIALIZED_BYTES = 200_000
const MAX_REPLAY_MESSAGE_ID_CHARS = 200
/** Session updates that may belong to a Kimi background turn when no task is active. */
const BACKGROUND_UPDATE_KINDS = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'usage_update',
])

/** Message identity carried by streamed text updates; used to reject replayed/late chunks. */
function updateMessageId(update) {
  const kind = update && update.sessionUpdate
  if (kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk') return ''
  return update.messageId ? String(update.messageId) : ''
}

/**
 * Collect the history replayed by `session/load` into a display-only list.
 * Thoughts/plans/usage are intentionally skipped: the panel shows the conversation
 * (user/assistant text + tool rows), not the model's private reasoning.
 */
function captureImportUpdate(capture, update) {
  if (!capture || !update) return
  const kind = update.sessionUpdate
  if (kind === 'user_message_chunk' || kind === 'agent_message_chunk') {
    const text = update.content && typeof update.content.text === 'string' ? update.content.text : ''
    if (!text) return
    const role = kind === 'user_message_chunk' ? 'user' : 'agent'
    const messageId = update.messageId ? String(update.messageId).slice(0, MAX_REPLAY_MESSAGE_ID_CHARS) : ''
    const roomInItem = (item) => Math.max(0, MAX_REPLAY_TEXT_CHARS - String(item.text || '').length)
    const last = capture.items[capture.items.length - 1]
    if (last && last.role === role && (!messageId || last.messageId === messageId)) {
      const room = roomInItem(last)
      const chunk = text.length <= room ? text : text.slice(0, room)
      if (chunk.length < text.length) capture.truncated = true
      last.text += chunk
      capture.textChars += chunk.length
    } else {
      const chunk = text.length <= MAX_REPLAY_TEXT_CHARS ? text : text.slice(0, MAX_REPLAY_TEXT_CHARS)
      if (chunk.length < text.length) capture.truncated = true
      capture.items.push({ role, text: chunk, messageId })
      capture.textChars += chunk.length
    }
    // Replay is display-only and must stay bounded even if a malicious/broken server streams
    // an unbounded history before session/load returns. Keep at most 2x the final text budget
    // in memory, dropping the oldest conversation items first (tool rows carry no text).
    if (capture.textChars > MAX_REPLAY_TEXT_CHARS * 2) {
      const idx = capture.items.findIndex((x) => x.role !== 'tool')
      if (idx >= 0) {
        capture.textChars -= String(capture.items[idx].text || '').length
        capture.items.splice(idx, 1)
        capture.truncated = true
      }
    }
  } else if (kind === 'tool_call') {
    capture.items.push({
      role: 'tool',
      toolCallId: String(update.toolCallId || '').slice(0, 200),
      title: String(update.title || '').slice(0, 200),
      kind: String(update.kind || '').slice(0, 64),
      status: String(update.status || '').slice(0, 32),
    })
  } else if (kind === 'tool_call_update') {
    const id = String(update.toolCallId || '')
    const item = capture.items.find((x) => x.role === 'tool' && x.toolCallId === id)
    if (item) {
      if (update.title) item.title = String(update.title).slice(0, 200)
      if (update.status) item.status = String(update.status).slice(0, 32)
    }
  } else {
    return
  }
  if (capture.items.length > MAX_REPLAY_ITEMS * 2) {
    capture.truncated = true
    capture.items = capture.items.slice(-MAX_REPLAY_ITEMS)
  }
  trimReplayBytes(capture)
}

function finalizeReplay(capture) {
  if (!capture) return { items: [], truncated: false, capturedAt: new Date().toISOString() }
  let items = Array.isArray(capture.items) ? capture.items.slice() : []
  let truncated = Boolean(capture.truncated)
  // Keep the newest text first so the tail of a long conversation survives the display cap.
  let textChars = 0
  const kept = []
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    const len = item.role === 'tool' ? 0 : String(item.text || '').length
    if (textChars + len > MAX_REPLAY_TEXT_CHARS) {
      truncated = true
      if (item.role !== 'tool') continue
    }
    kept.push(item)
    textChars += len
  }
  items = kept.reverse()
  if (items.length > MAX_REPLAY_ITEMS) {
    items = items.slice(-MAX_REPLAY_ITEMS)
    truncated = true
  }
  const trimmed = trimReplayItemsToBytes(items)
  items = trimmed.items
  truncated = truncated || trimmed.truncated
  return { items, truncated, capturedAt: new Date().toISOString() }
}

/**
 * Serialized UTF-8 byte length of the complete replay payload sent over the route.
 *
 * Why include metadata: the route returns `{ items, truncated, capturedAt }`; budgeting only
 * `items` let a replay at 199999 item bytes become 200066 bytes once metadata was added.
 * The placeholder timestamp has the same fixed length as a real ISO timestamp, and
 * `truncated: false` is one byte longer than `true`, so any final payload fits this measure.
 */
function replayPayloadBytes(items) {
  try {
    return Buffer.byteLength(JSON.stringify({
      items: Array.isArray(items) ? items : [],
      truncated: false,
      capturedAt: '2000-01-01T00:00:00.000Z',
    }), 'utf8')
  } catch {
    return MAX_REPLAY_SERIALIZED_BYTES + 1
  }
}

/** Enforce the hard serialized-byte budget, not just per-item text caps. */
function trimReplayItemsToBytes(items) {
  const list = Array.isArray(items) ? items.slice() : []
  let truncated = false
  while (replayPayloadBytes(list) > MAX_REPLAY_SERIALIZED_BYTES && list.length) {
    truncated = true
    const textIndex = list.findIndex((item) => item && item.role !== 'tool' && String(item.text || '').length > 0)
    if (textIndex < 0) {
      list.shift()
      continue
    }
    const item = list[textIndex]
    const text = String(item.text || '')
    // Roughly three UTF-8 bytes per CJK character; drop at least one char and re-measure.
    const over = replayPayloadBytes(list) - MAX_REPLAY_SERIALIZED_BYTES
    const drop = Math.max(1, Math.min(text.length, Math.ceil(over / 3)))
    item.text = text.slice(drop)
    if (!item.text) list.splice(textIndex, 1)
  }
  return { items: list, truncated }
}

function trimReplayBytes(capture) {
  if (!capture) return
  const before = replayPayloadBytes(capture.items)
  if (before <= MAX_REPLAY_SERIALIZED_BYTES) return
  const out = trimReplayItemsToBytes(capture.items)
  capture.items = out.items
  capture.textChars = out.items.reduce((sum, item) => sum + (item.role === 'tool' ? 0 : String(item.text || '').length), 0)
  capture.truncated = true
}

/** First non-empty line of a prompt, stripped of markdown decoration, used as a title. */
export function deriveTitle(prompt, fallback = 'Kimi 协同') {
  const line = String(prompt || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
    .find((l) => l.length > 0)
  if (!line) return fallback
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}

/** Build the structured handoff prompt that is actually sent to Kimi (and shown verbatim). */
export function composeHandoffPrompt({ title, prompt, context, cwd, seq } = {}) {
  const body = String(prompt || '').trim()
  const lines = []
  lines.push('你在 DSH 的 Kimi 协同线程里作为独立协作者/评审工作。用户可以在这条线程的侧栏看到并修改这次交接的内容。')
  lines.push('')
  lines.push('## 任务')
  lines.push(`${title || deriveTitle(body)}${seq ? `（#${seq}）` : ''}`)
  lines.push('')
  if (context && String(context).trim()) {
    lines.push('## 背景与材料')
    lines.push(String(context).trim())
    lines.push('')
  }
  lines.push('## 要求')
  lines.push(body)
  lines.push('')
  lines.push('## 协作约定')
  if (cwd) lines.push(`- 工作目录：\`${cwd}\`（请只在与此任务相关的文件范围内操作）。`)
  lines.push('- 没有明确要求修改的文件不要改动；发现需要修改之处，请在结果中列出。')
  lines.push('- 结果请按顺序给出：结论、发现的问题、证据（文件与行号 / 命令输出）、下一步建议。')
  return lines.join('\n')
}

function cloneTask(task) {
  // Structured clone keeps broadcasts / SSE serialization safe from later mutation.
  try {
    return structuredClone(task)
  } catch {
    return JSON.parse(JSON.stringify(task))
  }
}

export class KimiManager {
  /**
   * @param {object} [options]
   * @param {object} [options.settings] initial settings (defaults to loadSettings())
   * @param {(dshSessionId: string) => string|undefined} [options.getSessionCwd] resolve DSH session cwd
   * @param {(line: string, ...args: any[]) => void} [options.log]
   */
  constructor(options = {}) {
    this.settings = options.settings || loadSettings()
    this.getSessionCwd = typeof options.getSessionCwd === 'function' ? options.getSessionCwd : () => undefined
    this.log = typeof options.log === 'function' ? options.log : () => {}
    this.stopping = false
    /** @type {Map<string, any>} dshSessionId -> session runtime */
    this.sessions = new Map()
    /** @type {Map<import('node:http').ServerResponse, string>} SSE connection -> allowed dshSessionId */
    this.subscribers = new Map()
    /** @type {Map<string, { dshSessionId: string, res: import('node:http').ServerResponse }>} panel token -> SSE connection */
    this.panelTokens = new Map()
    /** @type {Map<string, Set<(task: any) => void>>} taskId -> waiters */
    this.waiters = new Map()
    /** @type {Map<string, Promise<any>>} dshSessionId:kapSessionId -> in-flight import */
    this.kapImports = new Map()
    /** Test seam: a fake KAP client can be supplied without touching ~/.kimi-code. */
    this.kapClientFactory = typeof options.kapClientFactory === 'function'
      ? options.kapClientFactory
      : async () => {
        const inst = await discoverKap()
        if (!inst) {
          throw new KapError('未发现正在运行的 Kimi Web 实例；KAP 导入需要先启动 Kimi Web', { code: -1 })
        }
        return new KapApi(inst)
      }
    const rawPoll = Number(this.settings.usagePollSeconds)
    const pollSeconds = Number.isFinite(rawPoll) ? Math.max(0, Math.floor(rawPoll)) : 120
    this.usage = new UsageService({
      pollSeconds,
      onUpdate: (snapshot) => this.broadcast({ type: 'usage', usage: snapshot }),
    })
  }

  // ---------------------------------------------------------------------------------------
  // lifecycle
  // ---------------------------------------------------------------------------------------

  start() {
    this.stopping = false
    this.usage.start()
  }

  /** Gracefully stop ACP children / timers and flush stores. Safe to call twice. */
  async stop() {
    if (this.stopping) return
    this.stopping = true
    this.usage.stop()
    for (const sr of this.sessions.values()) {
      // queued work can no longer run after the host is going away
      for (const thread of sr.store.threads) {
        for (const task of thread.tasks) {
          if (task.status === 'queued') {
            task.status = 'interrupted'
            task.error = '宿主关闭，任务已中断'
            task.endedAt = new Date().toISOString()
            const attempt = threads.currentAttempt(task)
            if (attempt && threads.isActiveStatus(attempt.status)) {
              attempt.status = 'interrupted'
              attempt.error = attempt.error || '宿主关闭，任务已中断'
              attempt.endedAt = attempt.endedAt || task.endedAt
            }
          }
        }
      }
      for (const rt of sr.runtimes.values()) {
        if (rt.idleTimer) clearTimeout(rt.idleTimer)
        if (rt.cancelTimer) clearTimeout(rt.cancelTimer)
        rt.idleTimer = null
        this.settleAllPermissions(rt, 'cancelled')
      }
    }
    // Best-effort graceful shutdown of live ACP sessions: cancel any active turn, then ask
    // Kimi to close the session, before the child process trees are killed.
    const closes = []
    for (const sr of this.sessions.values()) {
      for (const rt of sr.runtimes.values()) {
        if (!rt.client) continue
        const thread = rt.threadId ? threads.findThread(sr.store, rt.threadId) : null
        const acpSid = thread && thread.acpSessionId
        if (!acpSid) continue
        if (rt.activeTaskId) {
          try { rt.client.cancel(acpSid) } catch { /* best-effort */ }
        }
        closes.push(rt.client.closeSession(acpSid).catch(() => {}))
      }
    }
    await Promise.allSettled(closes)
    const stops = []
    for (const sr of this.sessions.values()) {
      for (const rt of sr.runtimes.values()) {
        if (rt.client) stops.push(rt.client.stop('宿主关闭').catch(() => {}))
      }
    }
    await Promise.allSettled(stops)
    // Let runTask catch handlers settle tasks as interrupted before the final flush.
    await new Promise((resolve) => setTimeout(resolve, 60))
    for (const sr of this.sessions.values()) {
      if (sr.saveTimer) clearTimeout(sr.saveTimer)
      sr.saveTimer = null
      try {
        threads.saveStore(sr.store)
      } catch {
        /* best-effort */
      }
    }
    for (const res of [...this.subscribers.keys()]) {
      try {
        res.end()
      } catch {
        /* ignore */
      }
    }
    this.subscribers.clear()
    this.panelTokens.clear()
  }

  // ---------------------------------------------------------------------------------------
  // settings & usage
  // ---------------------------------------------------------------------------------------

  getSettings() {
    return { ...this.settings }
  }

  /** Persist a settings patch and apply live-visible fields immediately. */
  updateSettings(patch) {
    const next = updateSettings(patch || {})
    this.settings = next
    const rawPoll = Number(next.usagePollSeconds)
    const poll = Number.isFinite(rawPoll) ? Math.max(0, Math.floor(rawPoll)) : 120
    if (poll !== this.usage.pollSeconds) {
      this.usage.pollSeconds = poll
      if (!this.stopping) {
        this.usage.stop()
        this.usage.start()
      }
    }
    this.broadcast({ type: 'settings', settings: this.getSettings() })
    return this.getSettings()
  }

  async getUsage({ refresh = false } = {}) {
    if (refresh || !this.usage.snapshot.available) {
      try {
        return await this.usage.refresh()
      } catch {
        return this.usage.snapshot
      }
    }
    return this.usage.snapshot
  }

  // ---------------------------------------------------------------------------------------
  // session store helpers
  // ---------------------------------------------------------------------------------------

  getSession(dshSessionId) {
    const key = String(dshSessionId)
    let sr = this.sessions.get(key)
    if (sr) return sr
    const store = threads.loadStore(key) // also normalizes stale live states after a host restart
    sr = { dshSessionId: key, store, runtimes: new Map(), saveTimer: null }
    this.sessions.set(key, sr)
    return sr
  }

  saveNow(sr) {
    if (sr.saveTimer) {
      clearTimeout(sr.saveTimer)
      sr.saveTimer = null
    }
    try {
      threads.saveStore(sr.store)
    } catch (err) {
      this.log('saveStore failed', err && err.message)
    }
  }

  scheduleSave(sr, delayMs = 250) {
    if (sr.saveTimer) return
    sr.saveTimer = setTimeout(() => {
      sr.saveTimer = null
      try {
        threads.saveStore(sr.store)
      } catch (err) {
        this.log('saveStore failed', err && err.message)
      }
    }, delayMs)
    if (typeof sr.saveTimer.unref === 'function') sr.saveTimer.unref()
  }

  resolveSessionCwd(dshSessionId) {
    try {
      const cwd = this.getSessionCwd(dshSessionId)
      if (typeof cwd === 'string' && cwd.trim()) return cwd
    } catch {
      /* fall through to settings/default */
    }
    return undefined
  }

  /** Resolve and validate a thread working directory; throws a user-readable error. */
  resolveThreadCwd(dshSessionId, requested) {
    const raw =
      (typeof requested === 'string' && requested.trim() ? requested.trim() : '') ||
      this.resolveSessionCwd(dshSessionId) ||
      String(this.settings.defaultCwd || '').trim() ||
      process.cwd()
    const cwd = path.resolve(raw)
    let stat
    try {
      stat = fs.statSync(cwd)
    } catch {
      throw new Error(`工作目录不存在：${cwd}`)
    }
    if (!stat.isDirectory()) throw new Error(`工作目录不是目录：${cwd}`)
    return cwd
  }

  // ---------------------------------------------------------------------------------------
  // broadcasts / waiters
  // ---------------------------------------------------------------------------------------

  addSubscriber(res, sessionId) {
    // Every SSE stream is bound to one DSH session: an event carrying dshSessionId
    // is delivered only to subscribers of that same session, so one open panel
    // can never observe another session's tasks, prompts, or permission cards.
    const allowed = String(sessionId || '')
    if (!allowed) throw new Error('SSE 订阅必须带 sessionId')
    // The token is minted per SSE connection and only disclosed on that stream, so a
    // model-initiated tool call (which has no browser headers) cannot forge an approval.
    const token = randomBytes(24).toString('hex')
    this.panelTokens.set(token, { dshSessionId: allowed, res })
    this.subscribers.set(res, allowed)
    const cleanup = () => {
      this.subscribers.delete(res)
      const entry = this.panelTokens.get(token)
      if (entry && entry.res === res) this.panelTokens.delete(token)
    }
    res.on('close', cleanup)
    res.on('error', cleanup)
    // opening comment so the browser EventSource flips to open even if nothing is sent yet
    try {
      res.write(': connected\n\n')
    } catch {
      /* ignore */
    }
    return { unsubscribe: cleanup, token }
  }

  /** True only for a live panel stream that subscribed to this same DSH session. */
  hasPanelToken(sessionId, token) {
    const entry = typeof token === 'string' && token ? this.panelTokens.get(token) : null
    return Boolean(entry && entry.dshSessionId === String(sessionId || ''))
  }

  broadcast(event) {
    const payload = `data: ${JSON.stringify(event)}\n\n`
    const target = event && event.dshSessionId != null ? String(event.dshSessionId) : null
    for (const [res, sid] of [...this.subscribers]) {
      if (target !== null && sid !== target) continue
      try {
        if (!res.writableEnded) res.write(payload)
      } catch {
        this.subscribers.delete(res)
      }
    }
  }

  broadcastThread(sr, thread) {
    this.broadcast({ type: 'thread', dshSessionId: sr.dshSessionId, thread: this.threadSummary(sr, thread) })
  }

  broadcastThreads(sr) {
    this.broadcast({
      type: 'threads',
      dshSessionId: sr.dshSessionId,
      activeThreadId: sr.store.activeThreadId || null,
      threads: sr.store.threads.map((t) => this.threadSummary(sr, t)),
    })
  }

  notifyTask(sr, thread, task) {
    this.scheduleSave(sr)
    this.broadcast({
      type: 'task',
      dshSessionId: sr.dshSessionId,
      threadId: thread.id,
      task: cloneTask(task),
    })
    if (threads.TERMINAL_STATUSES.has(task.status)) this.settleWaiters(task)
  }

  settleWaiters(task) {
    const set = this.waiters.get(task.id)
    if (!set) return
    this.waiters.delete(task.id)
    for (const fn of set) {
      try {
        fn(task)
      } catch {
        /* ignore waiter errors */
      }
    }
  }

  /**
   * Wait for a task to reach a terminal state. Timeout is NOT a failure: it resolves with
   * `timedOut:true` and the still-active task so callers can say "still waiting / unknown".
   */
  waitForTask(dshSessionId, taskId, timeoutMs = 300_000) {
    return new Promise((resolve) => {
      const lookup = () => {
        const sr = this.getSession(dshSessionId)
        return threads.findTaskAnywhere(sr.store, taskId)
      }
      const found = lookup()
      if (!found) {
        resolve({ task: null, timedOut: false, notFound: true })
        return
      }
      if (threads.TERMINAL_STATUSES.has(found.task.status)) {
        resolve({ task: found.task, timedOut: false })
        return
      }
      let done = false
      let timer = null
      const waiter = (task) => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        resolve({ task, timedOut: false })
      }
      let set = this.waiters.get(taskId)
      if (!set) {
        set = new Set()
        this.waiters.set(taskId, set)
      }
      set.add(waiter)
      const ms = Math.max(0, Number(timeoutMs) || 0)
      timer = setTimeout(() => {
        if (done) return
        done = true
        set.delete(waiter)
        if (!set.size) this.waiters.delete(taskId)
        const again = lookup()
        resolve({ task: again ? again.task : found.task, timedOut: true })
      }, ms)
      if (typeof timer.unref === 'function' && ms > 0) timer.unref()
    })
  }

  // ---------------------------------------------------------------------------------------
  // views
  // ---------------------------------------------------------------------------------------

  currentStatus(thread) {
    let status = 'idle'
    for (const task of thread.tasks) {
      if (task.status === 'waiting_permission') return 'waiting_permission'
    }
    for (const task of thread.tasks) {
      if (task.status === 'running') return 'running'
    }
    for (const task of thread.tasks) {
      if (task.status === 'queued') return 'queued'
    }
    const latest = threads.latestTask(thread)
    return latest ? latest.status : status
  }

  threadSummary(sr, thread) {
    const latest = threads.latestTask(thread)
    return {
      id: thread.id,
      title: thread.title,
      cwd: thread.cwd,
      acpSessionId: thread.acpSessionId,
      acpTitle: thread.acpTitle || '',
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      config: { ...thread.config },
      configOptions: thread.configOptions || null,
      modes: thread.modes || null,
      active: sr.store.activeThreadId === thread.id,
      status: this.currentStatus(thread),
      taskCount: thread.tasks.length,
      lastTaskAt: latest ? latest.updatedAt : null,
      background: thread.background || null,
      origin: thread.origin || 'local',
      kapSessionId: thread.kapSessionId || null,
      kapTitle: thread.kapTitle || '',
      importedAt: thread.importedAt || null,
      replayCount: thread.replay && Array.isArray(thread.replay.items) ? thread.replay.items.length : 0,
    }
  }

  pendingPermissions(sr) {
    const out = []
    for (const thread of sr.store.threads) {
      for (const task of thread.tasks) {
        if (task.status === 'waiting_permission' && task.permission) {
          out.push({
            ...task.permission,
            dshSessionId: sr.dshSessionId,
            threadId: thread.id,
            taskId: task.id,
          })
        }
      }
    }
    return out
  }

  threadDetail(thread) {
    // `replay` can be tens of KB of history; the panel fetches it lazily through its own route
    // so a normal state snapshot stays small. Only the count travels with the summary.
    const { replay, ...rest } = thread
    return {
      ...rest,
      tasks: thread.tasks.slice(-MAX_STATE_TASKS),
      taskCount: thread.tasks.length,
      replayCount: replay && Array.isArray(replay.items) ? replay.items.length : 0,
    }
  }

  /** Complete snapshot the side panel renders from (also used on SSE reconnect). */
  state(dshSessionId, { threadId } = {}) {
    const sr = this.getSession(dshSessionId)
    let active = threadId ? threads.findThread(sr.store, threadId) : threads.activeThread(sr.store)
    if (!active && sr.store.threads.length) active = sr.store.threads[sr.store.threads.length - 1]
    return {
      dshSessionId: sr.dshSessionId,
      sessionCwd: this.resolveSessionCwd(sr.dshSessionId) || '',
      settings: this.getSettings(),
      usage: this.usage.snapshot,
      threads: sr.store.threads.map((t) => this.threadSummary(sr, t)),
      activeThreadId: active ? active.id : null,
      thread: active ? this.threadDetail(active) : null,
      pendingPermissions: this.pendingPermissions(sr),
      modes: [...ACP_MODES],
      thinkingLevels: [...THINKING_LEVELS],
      now: Date.now(),
    }
  }

  // ---------------------------------------------------------------------------------------
  // thread operations
  // ---------------------------------------------------------------------------------------

  createThread(dshSessionId, options = {}) {
    const sr = this.getSession(dshSessionId)
    const cwd = this.resolveThreadCwd(dshSessionId, options.cwd)
    const thread = threads.createThread(sr.store, {
      title: options.title || `Kimi 协同 · ${path.basename(cwd) || cwd}`,
      cwd,
      model: typeof options.model === 'string' ? options.model : this.settings.defaultModel || '',
      thinking: typeof options.thinking === 'string' ? options.thinking : this.settings.defaultThinking || '',
      mode: this.normalizeMode(options.mode || this.settings.defaultMode || 'default'),
    })
    threads.trimStore(sr.store)
    this.saveNow(sr)
    this.broadcastThreads(sr)
    this.broadcastThread(sr, thread)
    return this.threadSummary(sr, thread)
  }

  // ---------------------------------------------------------------------------------------
  // opt-in KAP import (v0.5). Nothing here runs unless kapContinuationEnabled is true.
  // ---------------------------------------------------------------------------------------

  async kapStatus() {
    if (!this.settings.kapContinuationEnabled) {
      return { enabled: false, available: false, reason: 'disabled' }
    }
    try {
      const client = await this.kapClientFactory()
      const inst = client && client.inst ? client.inst : {}
      return {
        enabled: true,
        available: true,
        product: inst.product || '',
        version: inst.version || '',
      }
    } catch (err) {
      return { enabled: true, available: false, reason: err && err.message ? err.message : String(err) }
    }
  }

  async listKapSessions(dshSessionId, { limit = 50 } = {}) {
    if (!this.settings.kapContinuationEnabled) {
      const err = new Error('KAP 跨端续聊未启用（设置中默认关闭）')
      err.details = { kind: 'kap', reason: 'disabled' }
      throw err
    }
    const client = await this.kapClientFactory()
    return client.listSessions(limit)
  }

  /**
   * Import one explicitly chosen KAP session as a NEW local thread.
   *
   * Safety rule from the v0.5 plan: the first attach MUST be `session/load` and MUST accept
   * its replay; there is no fallback to `session/new`, because a silent new session would
   * show "continued" while actually losing the original context.
   */
  async importKapThread(dshSessionId, options = {}) {
    const sid = String((options && options.kapSessionId) || '').trim()
    const key = `${dshSessionId}:${sid}`
    const pending = this.kapImports.get(key)
    if (pending) return pending
    const promise = this._importKapThread(dshSessionId, options).finally(() => {
      if (this.kapImports.get(key) === promise) this.kapImports.delete(key)
    })
    this.kapImports.set(key, promise)
    return promise
  }

  async _importKapThread(dshSessionId, { kapSessionId } = {}) {
    if (!this.settings.kapContinuationEnabled) {
      const err = new Error('KAP 跨端续聊未启用（设置中默认关闭）')
      err.details = { kind: 'kap', reason: 'disabled' }
      throw err
    }
    const sid = String(kapSessionId || '').trim()
    if (!sid) throw new Error('缺少 KAP 会话 ID')
    const sr = this.getSession(dshSessionId)
    const existing = sr.store.threads.find((t) => t.kapSessionId === sid)
    if (existing) return { thread: this.threadSummary(sr, existing), replayCount: existing.replay ? existing.replay.items.length : 0, existing: true }

    const client = await this.kapClientFactory()
    const info = await client.getSession(sid)
    const cwd = this.resolveThreadCwd(dshSessionId, info.cwd)
    const previousActive = sr.store.activeThreadId
    const thread = threads.createThread(sr.store, {
      title: `KAP · ${info.title || path.basename(cwd) || sid}`,
      cwd,
    })
    // An importing thread must stay invisible until session/load succeeds. Otherwise another
    // task (or another panel tab) could submit into it while its acpSessionId is still null and
    // the normal path would create a brand-new session — turning a failed "continuation" into a
    // silent replacement. Keep it out of the store until the load succeeds.
    sr.store.threads = sr.store.threads.filter((t) => t.id !== thread.id)
    sr.store.activeThreadId = previousActive
    thread.origin = 'kap'
    thread.kapSessionId = sid
    thread.kapTitle = info.title || ''
    thread.importedAt = new Date().toISOString()
    const rt = this.getRuntime(sr, thread)
    rt.importCapture = { items: [], textChars: 0, truncated: false }
    // session/load emits its replay notifications before the load response. The runtime must
    // already be addressable by the target ACP session id so those notifications reach the
    // import capture instead of being dropped as coming from an unknown session.
    rt.acpSessionId = sid
    try {
      const acp = await this.ensureClient(sr, thread, rt)
      const loaded = await acp.loadSession(sid, cwd)
      rt.acpSessionId = sid
      thread.acpSessionId = sid
      thread.acpTitle = info.title || ''
      thread.replay = finalizeReplay(rt.importCapture)
      this.applySessionOptionsToThread(thread, loaded)
      sr.store.threads.push(thread)
      sr.store.activeThreadId = thread.id
      this.saveNow(sr)
      this.broadcastThreads(sr)
      this.broadcastThread(sr, thread)
      return {
        thread: this.threadSummary(sr, thread),
        replayCount: thread.replay.items.length,
        existing: false,
      }
    } catch (err) {
      rt.importCapture = null
      this.stopRuntimeClient(rt, 'KAP 导入失败')
      // Do not restore `previousActive`: the user may have selected another thread while the
      // import was in flight. The importing thread never entered the store, so there is
      // nothing to clean from the active pointer.
      sr.runtimes.delete(thread.id)
      this.saveNow(sr)
      this.broadcastThreads(sr)
      throw new Error(`无法从 KAP 导入会话（session/load 失败，未创建新会话）：${err && err.message ? err.message : err}`)
    } finally {
      rt.importCapture = null
    }
  }

  getThreadReplay(dshSessionId, threadId) {
    const sr = this.getSession(dshSessionId)
    const thread = threads.findThread(sr.store, threadId)
    if (!thread) throw new Error('线程不存在')
    const replay = thread.replay && typeof thread.replay === 'object' ? thread.replay : null
    if (!replay) return { items: [], truncated: false, capturedAt: null }
    // Legacy stores written before the full-payload byte cap (b18aeb1) can hold a replay whose
    // items alone fit 200000 bytes but whose { items, truncated, capturedAt } payload exceeds
    // it. Re-apply the same full-payload trim on every read exit, copying items first so the
    // in-memory store is not mutated by the trimmer.
    const rawItems = Array.isArray(replay.items) ? replay.items : []
    const items = rawItems.map((item) => (item && typeof item === 'object' ? { ...item } : item))
    const trimmed = trimReplayItemsToBytes(items)
    const truncated = Boolean(replay.truncated) || trimmed.truncated
    return {
      items: trimmed.items,
      truncated,
      capturedAt: replay.capturedAt || (truncated ? new Date().toISOString() : null),
    }
  }

  normalizeMode(mode) {
    const value = String(mode || '').trim()
    return ACP_MODES.includes(value) ? value : 'default'
  }

  selectThread(dshSessionId, threadId) {
    const sr = this.getSession(dshSessionId)
    const thread = threads.findThread(sr.store, threadId)
    if (!thread) throw new Error('线程不存在')
    sr.store.activeThreadId = thread.id
    this.saveNow(sr)
    this.broadcastThreads(sr)
    return this.threadSummary(sr, thread)
  }

  renameThread(dshSessionId, threadId, title) {
    const sr = this.getSession(dshSessionId)
    const thread = threads.findThread(sr.store, threadId)
    if (!thread) throw new Error('线程不存在')
    const next = String(title || '').trim()
    if (!next) throw new Error('标题不能为空')
    thread.title = next.slice(0, 120)
    thread.updatedAt = new Date().toISOString()
    this.saveNow(sr)
    this.broadcastThread(sr, thread)
    this.broadcastThreads(sr)
    return this.threadSummary(sr, thread)
  }

  async deleteThread(dshSessionId, threadId) {
    const sr = this.getSession(dshSessionId)
    const thread = threads.findThread(sr.store, threadId)
    if (!thread) throw new Error('线程不存在')
    if (thread.tasks.some((t) => threads.isActiveStatus(t.status))) {
      throw new Error('线程仍有任务在排队或运行，请先取消后再删除')
    }
    const rt = sr.runtimes.get(threadId)
    if (rt) {
      if (rt.pumpRunning || rt.activeTaskId) throw new Error('线程仍在工作中，请先取消任务')
      if (rt.idleTimer) clearTimeout(rt.idleTimer)
      rt.idleTimer = null
      this.settleAllPermissions(rt, 'cancelled')
      if (rt.client) {
        try {
          if (thread.acpSessionId) await rt.client.closeSession(thread.acpSessionId)
        } catch {
          /* ignore */
        }
        await rt.client.stop('线程已删除').catch(() => {})
      }
      sr.runtimes.delete(threadId)
    }
    const index = sr.store.threads.indexOf(thread)
    if (index >= 0) sr.store.threads.splice(index, 1)
    if (sr.store.activeThreadId === threadId) {
      const fallback = sr.store.threads[sr.store.threads.length - 1]
      sr.store.activeThreadId = fallback ? fallback.id : null
    }
    this.saveNow(sr)
    this.broadcast({ type: 'thread-deleted', dshSessionId: sr.dshSessionId, threadId })
    this.broadcastThreads(sr)
    return this.state(dshSessionId)
  }

  /**
   * Effective ACP values as reported by Kimi (configOptions[].currentValue + modes.currentModeId).
   * These are the "actual" values the panel shows; `thread.config` is only the user's desired
   * value (which may apply on the next task when Kimi is busy/offline).
   */
  effectiveConfig(thread) {
    const options = Array.isArray(thread.configOptions) ? thread.configOptions : []
    const find = (id) => options.find((o) => o.id === id)
    const modeOpt = find('mode')
    const modelOpt = find('model')
    const thinkingOpt = find('thinking')
    const mode = (thread.modes && typeof thread.modes.currentModeId === 'string' && thread.modes.currentModeId)
      || (modeOpt && typeof modeOpt.currentValue === 'string' ? modeOpt.currentValue : null)
    return {
      model: modelOpt && typeof modelOpt.currentValue === 'string' ? modelOpt.currentValue : null,
      thinking: thinkingOpt && typeof thinkingOpt.currentValue === 'string' ? thinkingOpt.currentValue : null,
      mode: mode || null,
    }
  }

  /**
   * Update the thread's model / thinking / mode preference.
   *   - online & idle: apply live, read back, and on any failure restore the previous snapshot
   *     (then read back again); the thrown error carries { expected, actual, rollback } so the
   *     panel can show exactly what happened;
   *   - busy or ACP not started: only store the desired value ("next task takes effect") and
   *     leave the effective ACP values untouched.
   */
  async updateThreadConfig(dshSessionId, { threadId, model, thinking, mode } = {}) {
    const sr = this.getSession(dshSessionId)
    const thread = threadId ? threads.findThread(sr.store, threadId) : threads.activeThread(sr.store)
    if (!thread) throw new Error('线程不存在')
    const prev = { ...thread.config }
    const next = { ...thread.config }
    if (model !== undefined) next.model = String(model || '').trim()
    if (thinking !== undefined) {
      const value = String(thinking || '').trim()
      if (value && !THINKING_LEVELS.includes(value)) {
        throw new Error(`不支持的推理档：${value}（可用：${THINKING_LEVELS.join(' / ')} 或留空）`)
      }
      next.thinking = value
    }
    if (mode !== undefined) {
      const value = String(mode || '').trim()
      if (!ACP_MODES.includes(value)) throw new Error(`不支持的模式：${value}（可用：${ACP_MODES.join(' / ')}）`)
      next.mode = value
    }
    // Reject a model value the current ACP session does not offer before touching anything.
    if (model !== undefined && next.model) {
      const modelOpt = Array.isArray(thread.configOptions) ? thread.configOptions.find((o) => o.id === 'model') : null
      if (modelOpt && Array.isArray(modelOpt.options) && modelOpt.options.length
        && !modelOpt.options.some((o) => o.value === next.model)) {
        const actual = this.effectiveConfig(thread)
        const error = new Error(`Kimi 不支持 model="${next.model}"（可用：${modelOpt.options.map((o) => o.value).join(', ')}）`)
        error.details = {
          kind: 'config',
          expected: { ...next },
          actual,
          rollback: { attempted: false, ok: true, error: null },
        }
        throw error
      }
    }

    const rt = sr.runtimes.get(thread.id)
    // "busy" means a task is actually executing or waiting in the queue. A pump loop that is
    // only unwinding after the last task already cleared activeTaskId is NOT busy: waitForTask
    // resolves before pumpRunning flips to false, so treating pumpRunning as busy made an idle
    // thread look busy right after completion and silently downgraded a live config change to
    // "next task only".
    const busy = Boolean(rt && (rt.activeTaskId || thread.tasks.some((t) => t.status === 'queued')))
    if (!busy && rt && rt.client && rt.clientState === 'ready' && thread.acpSessionId) {
      // Apply to the live ACP session now so the next prompt inherits it; fail closed on mismatch.
      const beforeActual = this.effectiveConfig(thread)
      try {
        await this.applyResolvedConfig(sr, thread, rt, rt.client, next)
      } catch (err) {
        const reason = err && err.message ? err.message : String(err)
        // Restore the snapshot captured BEFORE the attempt (the actual values Kimi reported).
        const back = {
          mode: this.normalizeMode(beforeActual.mode || prev.mode || 'default'),
          model: beforeActual.model === null ? '' : beforeActual.model,
          thinking: beforeActual.thinking === null ? '' : beforeActual.thinking,
        }
        const rollback = { attempted: true, ok: false, error: null }
        try {
          await this.applyResolvedConfig(sr, thread, rt, rt.client, back)
          rollback.ok = true
        } catch (rbErr) {
          rollback.error = rbErr && rbErr.message ? rbErr.message : String(rbErr)
        }
        const actual = this.effectiveConfig(thread)
        // thread.config keeps the last successful desired value; the UI shows actual vs pending.
        thread.config = prev
        thread.updatedAt = new Date().toISOString()
        this.saveNow(sr)
        this.broadcastThread(sr, thread)
        this.broadcastThreads(sr)
        const fmt = (v) => `model=${v.model || '（默认）'}, thinking=${v.thinking || '（默认）'}, mode=${v.mode || '未知'}`
        const tail = rollback.ok
          ? '已恢复到切换前的实际值'
          : `恢复失败：${rollback.error || '未知原因'}`
        const error = new Error(`切换配置失败：${reason}。期望：${fmt(next)}；实际：${fmt(actual)}；${tail}`)
        error.details = {
          kind: 'config',
          expected: { ...next },
          actual,
          rollback,
        }
        throw error
      }
    }
    thread.config = next
    thread.updatedAt = new Date().toISOString()
    this.saveNow(sr)
    this.broadcastThread(sr, thread)
    this.broadcastThreads(sr)
    return this.threadSummary(sr, thread)
  }

  /**
   * Agent tool follow-up: append a task to the SAME thread (same ACP session) of an existing
   * task, resolved strictly inside this DSH session. Never creates a thread and never applies
   * composeHandoffPrompt (the prompt is sent exactly as given).
   */
  /**
   * Live queue facts for one task, always recomputed from the current task list (never from
   * a submit-time snapshot): after a wait lets the task start, it must no longer be called
   * "queued" (Kimi round-2 S1).
   */
  queueInfoForTask(thread, task) {
    if (!task || task.status !== 'queued') return { queuePosition: 0, blockedByTaskId: null }
    const tasks = Array.isArray(thread && thread.tasks) ? thread.tasks : []
    const index = tasks.indexOf(task)
    const ahead = (index > 0 ? tasks.slice(0, index) : []).filter((t) => threads.isActiveStatus(t.status))
    const queuedAhead = ahead.filter((t) => t.status === 'queued')
    const blocking = ahead.find((t) => t.status === 'running' || t.status === 'waiting_permission')
      || queuedAhead[queuedAhead.length - 1]
    return {
      queuePosition: queuedAhead.length + 1,
      blockedByTaskId: blocking ? blocking.id : null,
    }
  }

  followupTask(dshSessionId, input = {}) {
    if (this.stopping) throw new Error('Kimi 协同宿主正在关闭')
    const taskId = String(input.taskId || '').trim()
    if (!taskId) throw new Error('taskId 必填')
    const prompt = String(input.prompt || '').trim()
    if (!prompt) throw new Error('任务内容不能为空')
    if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`任务内容过长（上限 ${MAX_PROMPT_CHARS} 字符）`)
    const sr = this.getSession(dshSessionId)
    const found = threads.findTaskAnywhere(sr.store, taskId)
    if (!found) throw new Error(`任务不存在或不属于当前 DSH 会话：${taskId}`)
    const { thread } = found
    // Follow-ups inherit the thread config; callers cannot pass permission/model overrides.
    const { task } = this.submitTask(dshSessionId, {
      threadId: thread.id,
      kind: 'followup',
      source: 'agent',
      prompt,
      title: input.title,
    })
    // submitTask → pump may start a non-busy task synchronously (status "running"); when it was
    // queued behind active work we report that explicitly so callers never mistake it for a
    // dropped task.
    const status = task.status
    const busy = status === 'queued'
    const queue = this.queueInfoForTask(thread, task)
    return { task, thread, busy, blockedByTaskId: queue.blockedByTaskId, queuePosition: queue.queuePosition, status }
  }

  // ---------------------------------------------------------------------------------------
  // task submission / retry / resend / cancel
  // ---------------------------------------------------------------------------------------

  ensureThreadForTask(sr, input) {
    let thread
    if (input.threadId) {
      thread = threads.findThread(sr.store, input.threadId)
      if (!thread) throw new Error('线程不存在')
    } else {
      thread = threads.activeThread(sr.store)
    }
    if (!thread) {
      const cwd = this.resolveThreadCwd(sr.dshSessionId, input.cwd)
      thread = threads.createThread(sr.store, {
        title: input.title || deriveTitle(input.prompt) || `Kimi 协同 · ${path.basename(cwd) || cwd}`,
        cwd,
        model: this.settings.defaultModel || '',
        thinking: this.settings.defaultThinking || '',
        mode: this.normalizeMode(this.settings.defaultMode || 'default'),
      })
      threads.trimStore(sr.store)
      this.saveNow(sr)
      this.broadcastThreads(sr)
      this.broadcastThread(sr, thread)
    }
    return thread
  }

  validateTaskOverrides({ model, thinking, mode }, source = 'agent') {
    if (thinking !== undefined && thinking !== null && thinking !== '') {
      if (!THINKING_LEVELS.includes(String(thinking))) {
        throw new Error(`不支持的推理档：${thinking}（可用：${THINKING_LEVELS.join(' / ')}）`)
      }
    }
    if (mode !== undefined && mode !== null && mode !== '') {
      if (!ACP_MODES.includes(String(mode))) {
        throw new Error(`不支持的模式：${mode}（可用：${ACP_MODES.join(' / ')}）`)
      }
      // Permission mode is a user decision: only the sidebar panel may change it.
      if (source !== 'panel' && source !== 'user') {
        throw new Error('权限模式只能由用户在侧栏面板切换')
      }
    }
    if (model !== undefined && model !== null && typeof model !== 'string') {
      throw new Error('model 必须是字符串')
    }
  }

  /**
   * Create a task (queued, persisted) and start pumping the thread.
   * Agent handoffs (`source:'agent'`) are wrapped by composeHandoffPrompt so the exact text
   * sent to Kimi is also the text the user edits in the panel.
   */
  submitTask(dshSessionId, input = {}) {
    if (this.stopping) throw new Error('Kimi 协同宿主正在关闭')
    const prompt = String(input.prompt || '').trim()
    if (!prompt) throw new Error('任务内容不能为空')
    if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`任务内容过长（上限 ${MAX_PROMPT_CHARS} 字符）`)
    const source = input.source === 'panel' ? 'panel' : input.source === 'user' ? 'user' : 'agent'
    this.validateTaskOverrides(input, source)

    const sr = this.getSession(dshSessionId)
    const thread = this.ensureThreadForTask(sr, { ...input, prompt })
    const title = String(input.title || '').trim() || deriveTitle(prompt)
    const kind = input.kind === 'followup' || input.kind === 'handoff' ? input.kind : thread.tasks.length ? 'followup' : 'handoff'
    const isHandoff = kind === 'handoff' && source === 'agent'
    const fullPrompt = isHandoff
      ? composeHandoffPrompt({
          title,
          prompt,
          context: input.context,
          cwd: thread.cwd,
          seq: thread.tasks.length + 1,
        })
      : prompt

    const task = threads.createTask(thread, {
      kind,
      title: title.slice(0, 160),
      prompt: fullPrompt,
      context: typeof input.context === 'string' ? input.context : '',
      source,
      model: input.model ? String(input.model) : null,
      thinking: input.thinking ? String(input.thinking) : null,
      mode: input.mode ? String(input.mode) : null,
    })
    this.notifyTask(sr, thread, task)
    this.broadcastThread(sr, thread)
    this.pump(sr, thread)
    return { task, thread }
  }

  /** Retry a failed / cancelled / interrupted task as a NEW attempt; old attempts stay intact. */
  retryTask(dshSessionId, taskId) {
    const sr = this.getSession(dshSessionId)
    const found = threads.findTaskAnywhere(sr.store, taskId)
    if (!found) throw new Error('任务不存在')
    const { thread, task } = found
    if (!threads.TERMINAL_STATUSES.has(task.status) || task.status === 'completed') {
      throw new Error(`当前状态不可重试：${task.status}`)
    }
    task.status = 'queued'
    task.endedAt = null
    task.error = null
    task.stopReason = null
    task.permission = null
    task.resultText = ''
    task.thinkingText = ''
    task.tools = []
    task.plan = null
    task.usage = null
    task.acpTitle = ''
    delete task.cancelRequested
    task.updatedAt = new Date().toISOString()
    this.notifyTask(sr, thread, task)
    this.pump(sr, thread)
    return { task, thread }
  }

  /** Send an edited copy of an earlier task as a brand-new task linked by resendOf. */
  resendTask(dshSessionId, taskId, input = {}) {
    const sr = this.getSession(dshSessionId)
    const found = threads.findTaskAnywhere(sr.store, taskId)
    if (!found) throw new Error('任务不存在')
    const { thread, task } = found
    if (thread.tasks.some((t) => threads.isActiveStatus(t.status))) {
      // Still allowed: queued after the active one. Kept permissive on purpose.
    }
    const prompt = String(input.prompt !== undefined ? input.prompt : task.prompt || '').trim()
    if (!prompt) throw new Error('任务内容不能为空')
    if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`任务内容过长（上限 ${MAX_PROMPT_CHARS} 字符）`)
    this.validateTaskOverrides(input, 'panel')
    const clone = threads.createTask(thread, {
      kind: task.kind,
      title: String(input.title || task.title || deriveTitle(prompt)).slice(0, 160),
      prompt,
      context: input.context !== undefined ? String(input.context || '') : task.context || '',
      source: 'panel',
      model: input.model !== undefined ? input.model || null : task.model,
      thinking: input.thinking !== undefined ? input.thinking || null : task.thinking,
      mode: input.mode !== undefined ? input.mode || null : task.mode,
      resendOf: task.id,
      rootTaskId: task.rootTaskId || task.id,
      revision: Math.max(1, ...thread.tasks
        .filter((t) => (t.rootTaskId || t.id) === (task.rootTaskId || task.id))
        .map((t) => (Number.isInteger(t.revision) && t.revision > 0 ? t.revision : 1))) + 1,
    })
    this.notifyTask(sr, thread, clone)
    this.pump(sr, thread)
    return { task: clone, thread }
  }

  /**
   * Cancel a queued or active task.
   *   - queued: immediately marked cancelled (never reaches Kimi);
   *   - active: Kimi receives session/cancel, pending permission is answered cancelled, and a
   *     grace timer kills the ACP process if Kimi does not settle within 15s.
   */
  cancelTask(dshSessionId, taskId) {
    const sr = this.getSession(dshSessionId)
    const found = threads.findTaskAnywhere(sr.store, taskId)
    if (!found) throw new Error('任务不存在')
    const { thread, task } = found
    const now = new Date().toISOString()
    if (task.status === 'queued') {
      task.status = 'cancelled'
      task.stopReason = 'cancelled'
      task.endedAt = now
      task.updatedAt = now
      const attempt = threads.currentAttempt(task)
      if (attempt && attempt.status === 'queued') {
        attempt.status = 'cancelled'
        attempt.stopReason = 'cancelled'
        attempt.endedAt = now
      }
      this.notifyTask(sr, thread, task)
      this.broadcastThread(sr, thread)
      return { task, cancelled: true }
    }
    if (task.status !== 'running' && task.status !== 'waiting_permission') {
      throw new Error(`当前状态不可取消：${task.status}`)
    }
    const rt = sr.runtimes.get(thread.id)
    if (!rt || rt.activeTaskId !== taskId) {
      // No live runtime owns this task (should not happen); settle it locally.
      task.status = 'cancelled'
      task.stopReason = 'cancelled'
      task.endedAt = now
      task.permission = null
      task.updatedAt = now
      this.notifyTask(sr, thread, task)
      return { task, cancelled: true }
    }
    task.cancelRequested = true
    task.updatedAt = now
    this.settleTaskPermissions(rt, taskId, 'cancelled')
    this.notifyTask(sr, thread, task)
    try {
      // Only Kimi knows a prompt to cancel if the prompt RPC is actually in flight.
      // Otherwise the cancellation is honoured at the next checkpoint in runTask.
      if (rt.promptInFlight && rt.client && thread.acpSessionId) {
        rt.client.cancel(thread.acpSessionId)
      }
    } catch (err) {
      this.log('cancel notify failed', err && err.message)
    }
    if (rt.cancelTimer) clearTimeout(rt.cancelTimer)
    rt.cancelTimer = setTimeout(() => {
      rt.cancelTimer = null
      if (rt.activeTaskId === taskId && rt.client) {
        // Kimi did not honour session/cancel in time: stop the child so the task settles.
        rt.client.stop('取消超时，已停止 kimi acp 进程').catch(() => {})
        rt.killedForCancel = true
      }
    }, CANCEL_GRACE_MS)
    if (typeof rt.cancelTimer.unref === 'function') rt.cancelTimer.unref()
    return { task, cancelled: false, waitingForKimi: true }
  }

  // ---------------------------------------------------------------------------------------
  // permissions
  // ---------------------------------------------------------------------------------------

  /**
   * Answer a pending approval from the panel. Validates that the permission (and optionId)
   * still exists, then releases the blocked ACP reverse-RPC promise and returns the task.
   */
  resolvePermission(dshSessionId, permissionId, { optionId, outcome } = {}) {
    const sr = this.getSession(dshSessionId)
    for (const thread of sr.store.threads) {
      for (const task of thread.tasks) {
        const perm = task.permission
        if (!perm || perm.id !== permissionId) continue
        if (task.status !== 'waiting_permission') throw new Error('该审批请求已处理')
        const rt = sr.runtimes.get(thread.id)
        const entry = rt && rt.permissions ? rt.permissions.get(permissionId) : null
        if (!rt || !entry) throw new Error('审批请求已失效（Kimi 进程或任务已结束）')
        let reply
        if (outcome === 'cancel' || optionId === 'cancel') {
          reply = { outcome: { outcome: 'cancelled' } }
        } else {
          const picked = (perm.options || []).find((o) => o.optionId === optionId)
          if (!picked) throw new Error('无效的审批选项')
          reply = { outcome: { outcome: 'selected', optionId: picked.optionId } }
        }
        rt.permissions.delete(permissionId)
        task.permission = null
        task.status = 'running'
        task.updatedAt = new Date().toISOString()
        this.notifyTask(sr, thread, task)
        try {
          entry.resolve(reply)
        } catch {
          /* ignore */
        }
        return { task, thread }
      }
    }
    throw new Error('审批请求不存在')
  }

  pendingPermissionList(dshSessionId) {
    return this.pendingPermissions(this.getSession(dshSessionId))
  }

  // ---------------------------------------------------------------------------------------
  // runtime plumbing (ACP clients, session resume, config verification)
  // ---------------------------------------------------------------------------------------

  getRuntime(sr, thread) {
    let rt = sr.runtimes.get(thread.id)
    if (rt) return rt
    rt = {
      threadId: thread.id,
      client: null,
      clientState: 'stopped',
      startPromise: null,
      activeTaskId: null,
      acpSessionId: null,
      pumpRunning: false,
      pumpAgain: false,
      idleTimer: null,
      cancelTimer: null,
      permissions: new Map(),
      killedForCancel: false,
    }
    sr.runtimes.set(thread.id, rt)
    return rt
  }

  ensureClient(sr, thread, rt) {
    if (rt.client && rt.clientState === 'ready' && !rt.client.exited) return Promise.resolve(rt.client)
    if (rt.startPromise) return rt.startPromise
    rt.clientState = 'starting'
    const client = new AcpClient({
      bin: this.settings.kimiBin || '',
      cwd: thread.cwd,
      clientInfo: { name: 'dsh-use-kimi', version: '0.5.0' },
      log: (...args) => this.log('[acp]', ...args),
      onUpdate: (params) => this.onSessionUpdate(sr.dshSessionId, params),
      onPermission: (params, rpcId) => this.onPermission(sr.dshSessionId, params, rpcId),
      onExit: (info) => this.onClientExit(sr, thread, rt, client, info),
      onStderr: (line) => {
        if (/error|exception|fatal|auth/i.test(line)) this.log('[kimi stderr]', line.slice(0, 300))
      },
    })
    rt.client = client
    rt.startPromise = client
      .start()
      .then(() => {
        if (rt.client === client) rt.clientState = 'ready'
        return client
      })
      .catch((err) => {
        if (rt.client === client) {
          rt.client = null
          rt.clientState = 'stopped'
        }
        const message = err && err.message ? err.message : String(err)
        throw new Error(`无法启动 kimi acp：${message}`)
      })
      .finally(() => {
        if (rt.startPromise && rt.clientState !== 'stopped') rt.startPromise = null
        else rt.startPromise = null
      })
    return rt.startPromise
  }

  stopRuntimeClient(rt, reason) {
    const client = rt.client
    rt.client = null
    rt.clientState = 'stopped'
    rt.startPromise = null
    rt.acpSessionId = null
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    this.settleAllPermissions(rt, 'cancelled')
    if (client) client.stop(reason).catch(() => {})
  }

  onClientExit(sr, thread, rt, client, info) {
    if (rt.client === client) {
      rt.client = null
      rt.clientState = 'stopped'
      rt.startPromise = null
      rt.acpSessionId = null
    }
    // Any permission still parked on this process can never be answered now.
    this.settleAllPermissions(rt, 'cancelled')
    if (info && !info.expected && !this.stopping) {
      this.broadcast({
        type: 'notice',
        dshSessionId: sr.dshSessionId,
        threadId: thread.id,
        level: 'warn',
        text: `Kimi 协同进程已退出：${info.error ? info.error.message : '未知原因'}`,
      })
    }
  }

  async ensureSession(sr, thread, rt, client) {
    if (thread.acpSessionId) {
      const sid = thread.acpSessionId
      let resumed = null
      let resumeError = null
      // resume/load REPLAY the session history as session/update notifications. Those are
      // history (already shown in earlier tasks), not activity of the current task/background.
      rt.replayingSessionId = sid
      try {
        try {
          resumed = await client.resumeSession(sid, thread.cwd)
        } catch (err) {
          resumeError = err
          try {
            resumed = await client.loadSession(sid, thread.cwd)
          } catch (err2) {
            resumeError = err2
          }
        }
      } finally {
        if (rt.replayingSessionId === sid) rt.replayingSessionId = null
      }
      if (resumed) {
        rt.acpSessionId = sid
        this.applySessionOptionsToThread(thread, resumed)
        return sid
      }
      // Imported KAP threads must never degrade into a new session: a fresh session would look
      // like a continuation while losing the original context. Keep the old id and let the
      // user retry after the KAP/Kimi side recovers.
      if (thread.kapSessionId) {
        this.log('imported session resume/load failed', resumeError && resumeError.message)
        const err = new Error(`无法恢复导入的 KAP 会话（${resumeError ? resumeError.message : '未知错误'}）；为保护原上下文，未新建替代会话`)
        err.details = { kind: 'kap', reason: 'resume_failed' }
        throw err
      }
      // Both resume and load failed: keep the user's local thread, start a fresh Kimi session
      // and tell the panel explicitly that Kimi's context was reset.
      this.log('resume/load failed', resumeError && resumeError.message)
      this.broadcast({
        type: 'notice',
        dshSessionId: sr.dshSessionId,
        threadId: thread.id,
        level: 'warn',
        text: `无法恢复原 Kimi 会话（${resumeError ? resumeError.message : '未知错误'}），已在本线程新建 Kimi 会话，之前的 Kimi 上下文不可用。`,
      })
      thread.acpSessionId = null
      thread.acpTitle = ''
      thread.configOptions = null
    }
    const result = await client.newSession(thread.cwd)
    if (!result || !result.sessionId) throw new Error('Kimi 未返回会话 ID（session/new 结果为空）')
    thread.acpSessionId = result.sessionId
    rt.acpSessionId = result.sessionId
    this.applySessionOptionsToThread(thread, result)
    this.saveNow(sr)
    this.broadcastThread(sr, thread)
    return result.sessionId
  }

  applySessionOptionsToThread(thread, result) {
    if (result && Array.isArray(result.configOptions)) {
      thread.configOptions = result.configOptions
      const modeOption = result.configOptions.find((o) => o.id === 'mode')
      if (modeOption && typeof modeOption.currentValue === 'string') {
        thread.modes = { ...(thread.modes || {}), currentModeId: modeOption.currentValue }
      }
    }
    if (result && result.modes && typeof result.modes === 'object') {
      thread.modes = {
        ...(thread.modes || {}),
        ...(Array.isArray(result.modes.availableModes) ? { availableModes: result.modes.availableModes } : {}),
        ...(typeof result.modes.currentModeId === 'string' ? { currentModeId: result.modes.currentModeId } : {}),
      }
    }
  }

  /**
   * Apply the desired config (mode always; model/thinking when chosen) to the live ACP session
   * and verify each change through the read-back response. Throws before prompt if unverifiable.
   */
  async applyResolvedConfig(sr, thread, rt, client, desired) {
    const sid = thread.acpSessionId
    if (!sid) return
    const options = Array.isArray(thread.configOptions) ? thread.configOptions : []
    if (!options.length) {
      throw new Error('Kimi 未返回配置选项（configOptions 为空），无法核验模型/审批模式，已拒绝发送任务')
    }
    const modeOption = options.find((o) => o.id === 'mode')
    if (!modeOption || !Array.isArray(modeOption.options) || !modeOption.options.some((o) => o.value === 'default')) {
      throw new Error('Kimi 未提供手动审批模式（default），为确保人工审批安全，已拒绝发送任务')
    }
    const wantedMode = this.normalizeMode(desired.mode || 'default')
    await this.applyOneOption(sr, thread, rt, client, 'mode', wantedMode, { viaMode: true })
    const wantedModel = String(desired.model || '').trim()
    if (wantedModel) await this.applyOneOption(sr, thread, rt, client, 'model', wantedModel)
    const wantedThinking = String(desired.thinking || '').trim()
    if (wantedThinking) await this.applyOneOption(sr, thread, rt, client, 'thinking', wantedThinking)
  }

  async applyOneOption(sr, thread, rt, client, optionId, value, { viaMode = false } = {}) {
    const sid = thread.acpSessionId
    const options = Array.isArray(thread.configOptions) ? thread.configOptions : []
    const opt = options.find((o) => o.id === optionId)
    if (!opt) throw new Error(`Kimi 不支持配置项 ${optionId}`)
    const allowed = (opt.options || []).map((o) => o.value)
    if (!allowed.includes(value)) {
      throw new Error(`Kimi 不支持 ${optionId}="${value}"（可用：${allowed.join(', ')}）`)
    }
    const current = (thread.configOptions || []).find((o) => o.id === optionId)
    if (current && current.currentValue === value) return

    if (viaMode) {
      // ACP has a dedicated set_mode, but its response is empty; set_config_option returns the
      // full configOptions list we use to READ BACK the effective mode (fail closed if they differ).
      await client.setMode(sid, value)
      let readBack = null
      try {
        readBack = await client.setConfigOption(sid, 'mode', value)
      } catch (err) {
        // Older/partial agents may not accept set_config_option for mode; accept a matching
        // current_mode_update notification as proof, otherwise fail.
        if (thread.modes && thread.modes.currentModeId === value) return
        throw new Error(`设置模式 ${value} 后无法回读确认：${err && err.message ? err.message : err}`)
      }
      const cfg = readBack && Array.isArray(readBack.configOptions) ? readBack.configOptions : null
      if (!cfg) throw new Error('Kimi 未返回配置选项回读结果，无法确认模式')
      const after = cfg.find((o) => o.id === 'mode')
      if (!after || after.currentValue !== value) {
        throw new Error(`Kimi 模式切换未生效（期望 ${value}，实际 ${after ? after.currentValue : '未知'}）`)
      }
      thread.configOptions = cfg
      thread.modes = { ...(thread.modes || {}), currentModeId: value }
      return
    }

    const res = await client.setConfigOption(sid, optionId, value)
    const cfg = res && Array.isArray(res.configOptions) ? res.configOptions : null
    if (!cfg) throw new Error(`Kimi 未返回 ${optionId} 的配置回读结果，无法确认配置`)
    const after = cfg.find((o) => o.id === optionId)
    if (!after || after.currentValue !== value) {
      throw new Error(`Kimi 配置 ${optionId} 未生效（期望 ${value}，实际 ${after ? after.currentValue : '未知'}）`)
    }
    thread.configOptions = cfg
  }

  // ---------------------------------------------------------------------------------------
  // pump / runTask
  // ---------------------------------------------------------------------------------------

  pump(sr, thread) {
    const rt = this.getRuntime(sr, thread)
    if (rt.pumpRunning) {
      rt.pumpAgain = true
      return
    }
    rt.pumpRunning = true
    if (rt.idleTimer) {
      clearTimeout(rt.idleTimer)
      rt.idleTimer = null
    }
    ;(async () => {
      try {
        for (;;) {
          if (this.stopping) break
          const current = threads.findThread(sr.store, rt.threadId)
          if (!current) break
          const queued = current.tasks
            .filter((t) => t.status === 'queued')
            .sort((a, b) => a.seq - b.seq)[0]
          if (!queued) break
          await this.runTask(sr, current, rt, queued)
        }
      } catch (err) {
        this.log('pump error', err && err.message)
      } finally {
        rt.pumpRunning = false
      }
      const again = rt.pumpAgain
      rt.pumpAgain = false
      const current = threads.findThread(sr.store, rt.threadId)
      if (current && current.tasks.some((t) => t.status === 'queued')) {
        if (again || !this.stopping) this.pump(sr, current)
      } else {
        this.scheduleIdle(rt)
      }
    })()
  }

  scheduleIdle(rt) {
    if (rt.idleTimer) clearTimeout(rt.idleTimer)
    rt.idleTimer = null
    const minutes = Number(this.settings.idleMinutes) || 0
    if (minutes <= 0 || this.stopping || !rt.client) return
    rt.idleTimer = setTimeout(() => {
      rt.idleTimer = null
      if (!rt.pumpRunning && !rt.activeTaskId && rt.client) this.stopRuntimeClient(rt, '空闲自动关闭')
    }, minutes * 60_000)
    if (typeof rt.idleTimer.unref === 'function') rt.idleTimer.unref()
  }

  async runTask(sr, thread, rt, task) {
    rt.activeTaskId = task.id
    rt.killedForCancel = false
    const now = new Date().toISOString()
    const attemptSource = Array.isArray(task.attempts) && task.attempts.length > 0 ? 'retry' : task.source
    const attempt = threads.startAttempt(task, attemptSource)
    task.status = 'running'
    task.startedAt = task.startedAt || now
    task.endedAt = null
    task.error = null
    task.stopReason = null
    task.permission = null
    task.resultText = ''
    task.thinkingText = ''
    task.tools = []
    task.plan = null
    task.usage = null
    delete task.cancelRequested
    delete task.acpTitle
    delete task.precheckError
    attempt.status = 'running'
    attempt.startedAt = now
    task.updatedAt = now
    this.notifyTask(sr, thread, task)
    this.broadcastThread(sr, thread)

    let finalStatus = 'failed'
    let finalError = null
    try {
      // Re-validate the working directory on every run: it can disappear between tasks.
      const cwd = this.resolveThreadCwd(sr.dshSessionId, thread.cwd)
      if (cwd !== thread.cwd) thread.cwd = cwd
      if (!thread.cwd) throw new Error('线程缺少工作目录')
      const client = await this.ensureClient(sr, thread, rt)
      await this.ensureSession(sr, thread, rt, client)
      const overrides = {
        model: task.model || thread.config.model || '',
        thinking: task.thinking || thread.config.thinking || '',
        mode: task.mode || thread.config.mode || 'default',
      }
      // Fail closed: verify the approval mode (and chosen model/thinking) BEFORE prompting.
      await this.applyResolvedConfig(sr, thread, rt, client, overrides)
      thread.updatedAt = new Date().toISOString()
      this.broadcastThread(sr, thread)

      let stopReason = 'cancelled'
      let result = null
      if (!task.cancelRequested) {
        rt.promptInFlight = true
        try {
          result = await client.prompt(thread.acpSessionId, task.prompt)
        } finally {
          rt.promptInFlight = false
        }
        stopReason = result && result.stopReason ? String(result.stopReason) : 'end_turn'
      }
      task.stopReason = stopReason
      if (task.precheckError) {
        finalStatus = 'failed'
        finalError = task.precheckError
      } else if (stopReason === 'cancelled' || task.cancelRequested) {
        finalStatus = 'cancelled'
      } else {
        finalStatus = 'completed'
      }
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      if (this.stopping) {
        finalStatus = 'interrupted'
        finalError = '宿主关闭，任务已中断'
      } else if (task.cancelRequested) {
        finalStatus = 'cancelled'
        finalError = rt.killedForCancel ? null : message
      } else {
        finalStatus = 'failed'
        finalError = message
      }
    } finally {
      const end = new Date().toISOString()
      task.status = finalStatus
      task.error = finalError
      task.endedAt = end
      task.updatedAt = end
      delete task.cancelRequested
      attempt.status = finalStatus
      attempt.endedAt = end
      attempt.stopReason = task.stopReason || null
      attempt.error = finalError
      attempt.resultText = task.resultText || ''
      if (rt.cancelTimer) {
        clearTimeout(rt.cancelTimer)
        rt.cancelTimer = null
      }
      this.settleTaskPermissions(rt, task.id, 'cancelled')
      task.permission = null
      rt.activeTaskId = null
      this.notifyTask(sr, thread, task)
      this.broadcastThread(sr, thread)
    }
  }

  // ---------------------------------------------------------------------------------------
  // ACP callbacks
  // ---------------------------------------------------------------------------------------

  findRuntimeByAcpSession(sr, acpSessionId) {
    for (const rt of sr.runtimes.values()) {
      if (rt.acpSessionId && rt.acpSessionId === acpSessionId) return rt
      if (rt.replayingSessionId && rt.replayingSessionId === acpSessionId) return rt
    }
    return null
  }

  onSessionUpdate(dshSessionId, params) {
    const sr = this.getSession(dshSessionId)
    const update = params && params.update ? params.update : null
    if (!update) return
    const rt = this.findRuntimeByAcpSession(sr, params.sessionId)
    if (!rt) return
    // An import is collecting `session/load` history for display only; it must not be folded
    // into a task or the background section while the load request has no active task yet.
    if (rt.importCapture) {
      captureImportUpdate(rt.importCapture, update)
      return
    }
    // History replayed by session/resume or session/load must never enter a task or the
    // background section: it was already delivered (or belongs to past tasks).
    if (rt.replayingSessionId && rt.replayingSessionId === params.sessionId) return
    const thread = threads.findThread(sr.store, rt.threadId)
    if (!thread) return
    const task = rt.activeTaskId ? threads.findTask(thread, rt.activeTaskId) : null

    // Thread-level config/title updates arrive also between prompts; always keep them.
    if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
      thread.configOptions = update.configOptions
      const modeOption = update.configOptions.find((o) => o.id === 'mode')
      if (modeOption && typeof modeOption.currentValue === 'string') {
        thread.modes = { ...(thread.modes || {}), currentModeId: modeOption.currentValue }
      }
      this.saveNow(sr)
      this.broadcastThread(sr, thread)
    } else if (update.sessionUpdate === 'current_mode_update' && update.currentModeId) {
      thread.modes = { ...(thread.modes || {}), currentModeId: String(update.currentModeId) }
      this.saveNow(sr)
      this.broadcastThread(sr, thread)
    } else if (update.sessionUpdate === 'session_info_update' && update.title) {
      thread.acpTitle = String(update.title)
      this.scheduleSave(sr)
      this.broadcastThread(sr, thread)
    }

    if (!task) {
      // No task is waiting for output, but Kimi may still be finishing a turn after the user
      // stopped waiting (cancel timeout / host restart). Keep it as thread background instead
      // of dropping it or attaching it to the next task.
      this.applyBackgroundUpdate(sr, thread, update)
      return
    }
    // A background turn that already delivered chunks before the next task started may keep
    // streaming. Those chunks (same message/tool id) stay on the background section forever.
    if (this.belongsToBackground(thread, update)) {
      this.applyBackgroundUpdate(sr, thread, update)
      return
    }
    // Late updates belonging to a previously finished task are ignored.
    if (this.seenByOtherTask(thread, update, task)) return
    this.rememberUpdateOnTask(task, update)
    const events = threads.applySessionUpdate(task, update)
    for (const event of events) {
      if (event.type === 'delta') {
        this.scheduleSave(sr)
        this.broadcast({
          type: 'delta',
          dshSessionId,
          threadId: thread.id,
          taskId: task.id,
          kind: event.kind,
          text: event.text,
          messageId: event.messageId || null,
        })
      } else if (event.type === 'tool') {
        this.scheduleSave(sr)
        this.broadcast({
          type: 'tool',
          dshSessionId,
          threadId: thread.id,
          taskId: task.id,
          tool: event.tool,
        })
      } else if (event.type === 'tools') {
        // Budget eviction modified older tool entries too; broadcast the full settled list
        // so a browser that only merges single-tool events cannot keep stale detail (Kimi
        // review S3).
        this.scheduleSave(sr)
        this.broadcast({
          type: 'tools',
          dshSessionId,
          threadId: thread.id,
          taskId: task.id,
          tools: event.tools || task.tools || [],
        })
      } else if (event.type === 'plan') {
        this.scheduleSave(sr)
        this.broadcast({ type: 'plan', dshSessionId, threadId: thread.id, taskId: task.id, plan: event.plan })
      } else if (event.type === 'usage') {
        task.usage = event.usage
        this.scheduleSave(sr)
        this.broadcast({
          type: 'task-usage',
          dshSessionId,
          threadId: thread.id,
          taskId: task.id,
          usage: event.usage,
        })
      } else if (event.type === 'notice') {
        this.broadcast({
          type: 'notice',
          dshSessionId,
          threadId: thread.id,
          level: event.level || 'info',
          text: event.text || '',
        })
      } else if (event.type === 'commands') {
        this.broadcast({
          type: 'commands',
          dshSessionId,
          threadId: thread.id,
          taskId: task.id,
          commands: event.commands || [],
        })
      }
      // config/mode/title were handled above at thread level
    }
  }

  /** True when this chunk/tool update carries an id already owned by another task. */
  seenByOtherTask(thread, update, exceptTask) {
    const mid = updateMessageId(update)
    const tcid = update && update.toolCallId ? String(update.toolCallId) : ''
    if (!mid && !tcid) return false
    for (const t of thread.tasks) {
      if (t === exceptTask) continue
      if (mid && Array.isArray(t.messageIds) && t.messageIds.includes(mid)) return true
      if (tcid && (t.tools || []).some((x) => x && x.toolCallId === tcid)) return true
      // Evicted terminal tools only remain as tombstones; a late pending event for such a tool
      // still belongs to this other task and must not enter the active task (round 3, S2).
      if (tcid && (t.evictedTools || []).some((x) => x && x.toolCallId === tcid)) return true
    }
    return false
  }

  /** True when this chunk/tool update carries an id already owned by thread.background. */
  belongsToBackground(thread, update) {
    const bg = thread && thread.background
    if (!bg || typeof bg !== 'object') return false
    const mid = updateMessageId(update)
    const tcid = update && update.toolCallId ? String(update.toolCallId) : ''
    if (mid && Array.isArray(bg.messageIds) && bg.messageIds.includes(mid)) return true
    if (tcid && (bg.tools || []).some((x) => x && x.toolCallId === tcid)) return true
    if (tcid && (bg.evictedTools || []).some((x) => x && x.toolCallId === tcid)) return true
    return false
  }

  /** Remember message ids seen by this task (bounded; used to reject replayed/late chunks). */
  rememberUpdateOnTask(task, update) {
    const mid = updateMessageId(update)
    if (!mid) return
    if (!Array.isArray(task.messageIds)) task.messageIds = []
    if (!task.messageIds.includes(mid)) {
      task.messageIds.push(mid)
      if (task.messageIds.length > 200) task.messageIds.splice(0, task.messageIds.length - 200)
    }
  }

  /**
   * Output that arrives while no task is active (a Kimi background turn still finishing in
   * this session) is kept on `thread.background` instead of being dropped or attached to the
   * next task.
   */
  applyBackgroundUpdate(sr, thread, update) {
    const kind = update && update.sessionUpdate
    if (!BACKGROUND_UPDATE_KINDS.has(kind)) return
    const mid = updateMessageId(update)
    const tcid = update && update.toolCallId ? String(update.toolCallId) : ''
    for (const t of thread.tasks) {
      if (mid && Array.isArray(t.messageIds) && t.messageIds.includes(mid)) return
      if (tcid && (t.tools || []).some((x) => x && x.toolCallId === tcid)) return
      // A late pending tool_call for a tool already evicted from a finished task must not be
      // re-created on the background section (Kimi review round 4, S2).
      if (tcid && (t.evictedTools || []).some((x) => x && x.toolCallId === tcid)) return
    }
    if (!thread.background || typeof thread.background !== 'object') {
      thread.background = { resultText: '', thinkingText: '', tools: [], plan: null, usage: null, messageIds: [], updatedAt: null }
    }
    const bg = thread.background
    if (!Array.isArray(bg.tools)) bg.tools = []
    if (!Array.isArray(bg.messageIds)) bg.messageIds = []
    if (mid && !bg.messageIds.includes(mid)) {
      bg.messageIds.push(mid)
      if (bg.messageIds.length > 200) bg.messageIds.splice(0, bg.messageIds.length - 200)
    }
    const events = threads.applySessionUpdate(bg, update)
    if (!events.length) return
    bg.updatedAt = new Date().toISOString()
    this.scheduleSave(sr)
    this.broadcastThread(sr, thread)
  }

  /**
   * ACP reverse-RPC: Kimi asks the host to approve a tool call.
   * We park the request on the task (status waiting_permission) and resolve it only from the
   * panel. Malformed/unanswerable requests are rejected immediately so nothing hangs.
   */
  onPermission(dshSessionId, params, rpcId) {
    const cancel = { outcome: { outcome: 'cancelled' } }
    const sr = this.getSession(dshSessionId)
    const rt = this.findRuntimeByAcpSession(sr, params && params.sessionId)
    if (!rt) return Promise.resolve(cancel)
    const thread = threads.findThread(sr.store, rt.threadId)
    const task = thread && rt.activeTaskId ? threads.findTask(thread, rt.activeTaskId) : null
    if (!thread || !task || (task.status !== 'running' && task.status !== 'waiting_permission')) {
      return Promise.resolve(cancel)
    }
    const rawCall = params && params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : null
    const rawOptions = params && Array.isArray(params.options) ? params.options : []
    const options = rawOptions
      .filter((o) => o && typeof o.optionId === 'string' && typeof o.kind === 'string')
      .map((o) => ({ optionId: o.optionId, name: String(o.name || o.optionId), kind: o.kind }))
    const hasAllow = options.some((o) => o.kind.startsWith('allow'))
    if (!rawCall || typeof rawCall.title !== 'string' || !options.length || !hasAllow) {
      // Pre-check failed: never park the task forever on an unanswerable request.
      // We answer ACP `cancelled`, ask Kimi to stop the turn, and let runTask finalize the
      // task as failed with this reason once the prompt RPC settles.
      task.precheckError = 'Kimi 发来的审批请求缺少有效工具信息或可批准选项，已拒绝'
      task.updatedAt = new Date().toISOString()
      try {
        rt.client && rt.client.cancel(thread.acpSessionId)
      } catch {
        /* ignore */
      }
      return Promise.resolve(cancel)
    }
    if (task.status === 'waiting_permission' && task.permission) {
      // A second concurrent permission in the same turn: reject so the first stays answerable.
      return Promise.resolve(cancel)
    }
    return new Promise((resolve) => {
      const permission = {
        id: threads.newId('perm'),
        taskId: task.id,
        toolCallId: String(rawCall.toolCallId || ''),
        title: rawCall.title.slice(0, 500),
        kind: String(rawCall.kind || ''),
        rawInput: rawCall.rawInput === undefined ? null : rawCall.rawInput,
        locations: Array.isArray(rawCall.locations) ? rawCall.locations : [],
        contentText: summarizePermissionContent(rawCall.content),
        options,
        requestedAt: new Date().toISOString(),
        rpcId,
      }
      rt.permissions.set(permission.id, { resolve, taskId: task.id, threadId: thread.id })
      task.permission = permission
      task.status = 'waiting_permission'
      task.updatedAt = permission.requestedAt
      this.saveNow(sr)
      this.notifyTask(sr, thread, task)
      this.broadcastThread(sr, thread)
    })
  }

  /** Resolve & drop every pending permission of one task with a fixed ACP outcome. */
  settleTaskPermissions(rt, taskId, outcome) {
    if (!rt || !rt.permissions) return
    for (const [permId, entry] of [...rt.permissions]) {
      if (entry.taskId !== taskId) continue
      rt.permissions.delete(permId)
      try {
        entry.resolve(outcome === 'cancelled' ? { outcome: { outcome: 'cancelled' } } : outcome)
      } catch {
        /* ignore */
      }
    }
  }

  settleAllPermissions(rt, outcome = 'cancelled') {
    if (!rt || !rt.permissions) return
    for (const [permId, entry] of [...rt.permissions]) {
      rt.permissions.delete(permId)
      try {
        entry.resolve(outcome === 'cancelled' ? { outcome: { outcome: 'cancelled' } } : outcome)
      } catch {
        /* ignore */
      }
    }
  }

  // ---------------------------------------------------------------------------------------
  // tools-facing helpers
  // ---------------------------------------------------------------------------------------

  /** Serializable view of a task for DSH tools (includes prompt actually sent + result). */
  taskView(task, extra = {}) {
    // `modelFacing` hides everything that could let the model forge or replay an approval:
    // permission ids/options/title stay panel-only, the model only learns "waiting for user".
    const { modelFacing = false, ...rest } = extra
    const terminal = threads.TERMINAL_STATUSES.has(task.status)
    const view = {
      ok: task.status === 'completed',
      status: task.status,
      terminal,
      dshSessionId: rest.dshSessionId,
      threadId: rest.threadId,
      taskId: task.id,
      seq: task.seq,
      kind: task.kind,
      title: task.title,
      source: task.source,
      prompt: task.prompt,
      resultText: task.resultText || '',
      stopReason: task.stopReason || null,
      error: task.error || null,
      attempts: Array.isArray(task.attempts) ? task.attempts.length : 0,
      attempt: Number(task.attempt) || 0,
      rootTaskId: task.rootTaskId || task.id,
      revision: Number.isInteger(task.revision) && task.revision > 0 ? task.revision : 1,
      resendOf: task.resendOf || null,
      tools: (task.tools || []).map((t) => ({ title: t.title, status: t.status, kind: t.kind })),
      plan: task.plan || null,
      permission: modelFacing
        ? null
        : task.permission
          ? {
              id: task.permission.id,
              title: task.permission.title,
              kind: task.permission.kind,
              options: task.permission.options,
            }
          : null,
      usage: task.usage || null,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      endedAt: task.endedAt,
    }
    if (modelFacing) view.awaitingApproval = task.status === 'waiting_permission'
    return { ...view, ...rest }
  }

  getTaskView(dshSessionId, taskId, { modelFacing = false } = {}) {
    const sr = this.getSession(dshSessionId)
    const found = threads.findTaskAnywhere(sr.store, taskId)
    if (!found) return null
    const queue = this.queueInfoForTask(found.thread, found.task)
    return this.taskView(found.task, {
      dshSessionId: sr.dshSessionId,
      threadId: found.thread.id,
      modelFacing,
      queuePosition: queue.queuePosition,
      blockedByTaskId: queue.blockedByTaskId,
    })
  }

  /** Lightweight list of tasks for tools (default: active thread, newest last). */
  listTaskViews(dshSessionId, { threadId, limit = 20, modelFacing = false } = {}) {
    const sr = this.getSession(dshSessionId)
    const thread = threadId ? threads.findThread(sr.store, threadId) : threads.activeThread(sr.store)
    if (!thread) return { thread: null, tasks: [] }
    const tasks = thread.tasks.slice(-Math.max(1, Math.min(100, Number(limit) || 20)))
    return {
      thread: this.threadSummary(sr, thread),
      tasks: tasks.map((task) => {
        const queue = this.queueInfoForTask(thread, task)
        return this.taskView(task, {
          dshSessionId: sr.dshSessionId,
          threadId: thread.id,
          modelFacing,
          queuePosition: queue.queuePosition,
          blockedByTaskId: queue.blockedByTaskId,
        })
      }),
    }
  }

  /**
   * Wait on an existing task again. Used by tools to poll a still-running task; never throws
   * for timeout (returns the same timedOut contract as waitForTask).
   */
  async waitTaskForTool(dshSessionId, taskId, timeoutMs, { modelFacing = false } = {}) {
    const result = await this.waitForTask(dshSessionId, taskId, timeoutMs)
    if (result.notFound || !result.task) return { ok: false, error: '任务不存在', task: null, timedOut: false }
    const sr = this.getSession(dshSessionId)
    const found = threads.findTaskAnywhere(sr.store, taskId)
    const threadId = found ? found.thread.id : undefined
    const queue = found
      ? this.queueInfoForTask(found.thread, found.task || result.task)
      : { queuePosition: 0, blockedByTaskId: null }
    const busy = result.task.status === 'queued'
    return {
      ok: result.task.status === 'completed',
      task: this.taskView(result.task, {
        dshSessionId: sr.dshSessionId,
        threadId,
        modelFacing,
        queuePosition: queue.queuePosition,
        blockedByTaskId: queue.blockedByTaskId,
      }),
      timedOut: result.timedOut,
      busy,
      queuePosition: queue.queuePosition,
      blockedByTaskId: queue.blockedByTaskId,
    }
  }
}

/** Compact one-line-ish preview of ACP permission toolCall content for the panel card. */
function summarizePermissionContent(content) {
  if (!content) return ''
  const items = Array.isArray(content) ? content : [content]
  const parts = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'content' && item.content && item.content.type === 'text') parts.push(String(item.content.text || ''))
    else if (item.type === 'diff') parts.push(`[diff] ${item.path || ''}`)
    else if (item.type === 'terminal') parts.push(`[terminal ${item.terminalId || ''}]`)
  }
  return parts.join('\n').slice(0, 4000)
}
