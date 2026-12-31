/**
 * lib/threads.js — persistent collaboration threads for one DSH session.
 *
 * Storage model (all on this machine, no cloud sync):
 *   ~/.dsh/dsh-use-kimi/threads/<dsh-session>.json
 *     { version, dshSessionId, activeThreadId, threads: [ { id, acpSessionId, cwd, config,
 *       configOptions, modes, tasks: [ { id, seq, kind, prompt, status, resultText, tools,
 *       plan, permission, attempts, ... } ] } ] }
 *
 * Why one JSON file per DSH session? A thread belongs to exactly one DSH conversation, so
 * deleting/looking up a DSH session is a single file operation and one session's history
 * can never leak into another. Files are written atomically (tmp + rename).
 *
 * What survives a host restart: everything except live transport. Any task left in a
 * non-terminal status is rewritten to `interrupted` on load (the ACP turn is gone); the
 * thread keeps its `acpSessionId` so the next task can `session/resume` it (or create a
 * fresh thread if resume fails).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const MAX_THREADS = 30
export const MAX_TASKS_PER_THREAD = 200
// Tool trace budgets (Kimi A3): the panel may expand full details, but one huge tool payload
// must never bloat the per-session store or freeze the browser panel.
export const MAX_TOOL_TEXT = 8000
export const MAX_TOOL_CONTENT_JSON = 32000
export const MAX_TOOL_RAW_INPUT = 16000
export const MAX_TASK_TOOL_CHARS = 160000
// Bounded memory of evicted toolCallIds: a late tool_call(pending) must not resurrect a
// tool whose details were already evicted by the budget (Kimi review S2).
export const MAX_EVICTED_TOOL_TOMBSTONES = 64

export function baseDir() {
  return process.env.DSH_USE_KIMI_HOME || path.join(os.homedir(), '.dsh', 'dsh-use-kimi')
}

export function threadsDir() {
  return path.join(baseDir(), 'threads')
}

export function safeFile(dshSessionId) {
  const raw = String(dshSessionId || 'unknown')
  let encoded = encodeURIComponent(raw).replace(/%/g, '_')
  if (encoded.length > 80) {
    const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10)
    encoded = `${encoded.slice(0, 64)}_${hash}`
  }
  return `${encoded}.json`
}

export function storePath(dshSessionId) {
  return path.join(threadsDir(), safeFile(dshSessionId))
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`
}

export function createEmptyStore(dshSessionId) {
  return {
    version: 1,
    dshSessionId: String(dshSessionId),
    updatedAt: new Date().toISOString(),
    activeThreadId: null,
    threads: [],
  }
}

export const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'interrupted'])
// Tool-call terminal states are sticky: a late/duplicated tool_call_update must never turn a
// finished tool back into pending/in_progress (Kimi review S2).
const TOOL_TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled'])
// Older v0.4.1 builds persisted localized omission copy into tool details and marker
// titles. Loading must sanitize those old records back to the structured-only form
// (Kimi review round 4, S3 legacy migration).
const LEGACY_OMIT_SUFFIX = /\n?…（较旧工具详情已省略）\s*$/u
const LEGACY_OMIT_COUNT = /已省略\s*(\d+)\s*个较早工具/u

export function createThread(store, data = {}) {
  const now = new Date().toISOString()
  const thread = {
    id: newId('thr'),
    title: String(data.title || 'Kimi 协同').slice(0, 120),
    cwd: String(data.cwd || ''),
    acpSessionId: null,
    acpTitle: '',
    createdAt: now,
    updatedAt: now,
    config: {
      model: String(data.model || ''),
      thinking: String(data.thinking || ''),
      mode: String(data.mode || 'default'),
    },
    configOptions: null,
    modes: null,
    tasks: [],
    nextSeq: 1,
  }
  store.threads.push(thread)
  store.activeThreadId = thread.id
  return thread
}

export function findThread(store, threadId) {
  if (!threadId) return undefined
  return store.threads.find((t) => t.id === threadId)
}

export function activeThread(store) {
  const current = findThread(store, store.activeThreadId)
  if (current) return current
  const latest = store.threads[store.threads.length - 1]
  if (latest) store.activeThreadId = latest.id
  return latest
}

export function createTask(thread, data = {}) {
  const now = new Date().toISOString()
  const id = newId('task')
  const task = {
    id,
    seq: thread.nextSeq++,
    kind: data.kind === 'followup' ? 'followup' : 'handoff',
    title: String(data.title || '').slice(0, 160),
    prompt: String(data.prompt || ''),
    context: String(data.context || ''),
    source: data.source === 'panel' ? 'panel' : data.source === 'user' ? 'user' : 'agent',
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    endedAt: null,
    attempt: 0,
    attempts: [],
    resultText: '',
    thinkingText: '',
    stopReason: null,
    error: null,
    tools: [],
    plan: null,
    permission: null,
    usage: null,
    model: data.model || null,
    thinking: data.thinking || null,
    mode: data.mode || null,
    resendOf: data.resendOf || null,
    // Edit & resend creates a NEW task and never mutates the original: rootTaskId ties the
    // family together, revision numbers the versions (1 = original, 2 = first resend, ...).
    rootTaskId: data.rootTaskId || id,
    revision: Number.isInteger(data.revision) && data.revision > 0 ? data.revision : 1,
    evictedTools: [],
  }
  thread.tasks.push(task)
  thread.updatedAt = now
  return task
}

export function findTask(thread, taskId) {
  if (!thread) return undefined
  return thread.tasks.find((t) => t.id === taskId)
}

/** Find a task across every thread of a store (task ids are globally unique). */
export function findTaskAnywhere(store, taskId) {
  for (const thread of store.threads) {
    const task = findTask(thread, taskId)
    if (task) return { thread, task }
  }
  return null
}

export function latestTask(thread) {
  return thread && thread.tasks.length ? thread.tasks[thread.tasks.length - 1] : undefined
}

export function isActiveStatus(status) {
  return status === 'queued' || status === 'running' || status === 'waiting_permission'
}

/**
 * Rebuild rootTaskId/revision from resendOf links after loading.
 * v0.4.0 tasks only stored `resendOf` (no rootTaskId/revision), so a naive per-task
 * default (rootTaskId=id, revision=1) split one resend chain into unrelated roots (Kimi
 * review S4). v0.4.1 tasks already carry a persisted family: those values are authoritative
 * and must survive a missing/trimmed parent or a second normalizeStore() pass (Kimi round-2
 * S4); only tasks without family metadata are rebuilt. Cycles are still cut at the earliest
 * task so every member resolves to the same root deterministically.
 */
function hasFamily(task) {
  return typeof task.rootTaskId === 'string' && task.rootTaskId.length > 0
    && Number.isInteger(task.revision) && task.revision > 0
}

function rebuildResendChains(thread) {
  const tasks = Array.isArray(thread.tasks) ? thread.tasks : []
  const byId = new Map(tasks.map((t) => [t.id, t]))
  for (const task of tasks) {
    const path = []
    const at = new Map()
    let cur = task
    while (cur && byId.has(cur.id)) {
      if (at.has(cur.id)) {
        const cycle = path.slice(at.get(cur.id))
        let victim = cycle[0]
        for (const node of cycle) {
          if ((Number(node.seq) || 0) < (Number(victim.seq) || 0)) victim = node
        }
        if (victim) victim.resendOf = null
        break
      }
      at.set(cur.id, path.length)
      path.push(cur)
      cur = cur.resendOf && byId.has(cur.resendOf) ? byId.get(cur.resendOf) : null
    }
  }
  const memo = new Map()
  const resolve = (task, stack) => {
    if (hasFamily(task)) return { root: task.rootTaskId, rev: task.revision }
    if (memo.has(task.id)) return memo.get(task.id)
    const parent = task.resendOf && byId.has(task.resendOf) ? byId.get(task.resendOf) : null
    let result
    if (!parent || stack.has(parent.id)) {
      result = { root: task.id, rev: 1 }
    } else {
      stack.add(task.id)
      const pr = resolve(parent, stack)
      stack.delete(task.id)
      result = { root: pr.root, rev: pr.rev + 1 }
    }
    memo.set(task.id, result)
    return result
  }
  for (const task of tasks) {
    if (hasFamily(task)) continue
    const r = resolve(task, new Set())
    task.rootTaskId = r.root
    task.revision = r.rev
  }
}

/** Normalize one persisted tool container (task or thread.background) in place. */
function normalizeToolContainer(container) {
  if (!Array.isArray(container.tools)) container.tools = []
  if (!Array.isArray(container.evictedTools)) container.evictedTools = []
  else container.evictedTools = container.evictedTools
    // Only terminal tools are tombstoned: an in-progress tool that budget had to evict
    // must still accept its later completion update (Kimi review round 3, S2).
    .filter((entry) => entry && typeof entry === 'object' && entry.toolCallId
      && TOOL_TERMINAL_STATUSES.has(entry.status || 'pending'))
    .slice(-MAX_EVICTED_TOOL_TOMBSTONES)
  container.tools = container.tools
    .filter((tool) => tool && typeof tool === 'object')
    .map((tool) => migrateLegacyTool(tool))
  enforceTaskToolBudget(container)
}

/** Rewrite impossible live states after a host restart and keep the store bounded. */
export function normalizeStore(store) {
  if (!store || typeof store !== 'object') return store
  for (const thread of store.threads || []) {
    if (!Array.isArray(thread.tasks)) thread.tasks = []
    for (const task of thread.tasks) {
      normalizeToolContainer(task)
      if (isActiveStatus(task.status)) {
        task.status = 'interrupted'
        task.error = '宿主重启，任务已中断'
        task.permission = null
        task.endedAt = task.endedAt || new Date().toISOString()
        for (const attempt of task.attempts || []) {
          if (isActiveStatus(attempt.status)) {
            attempt.status = 'interrupted'
            attempt.error = attempt.error || '宿主重启，任务已中断'
            attempt.endedAt = attempt.endedAt || task.endedAt
          }
        }
      }
    }

    // The background section (a Kimi turn that outlived its task) persists its own tool
    // list. It must go through the same legacy migration and budget pass, otherwise old
    // omission copy or oversized content can survive there forever (Kimi review round 5).
    if (thread.background && typeof thread.background === 'object') {
      normalizeToolContainer(thread.background)
    }
    rebuildResendChains(thread)
  }
  trimStore(store)
  return store
}

export function trimStore(store) {
  if (!store || !Array.isArray(store.threads)) return store
  while (store.threads.length > MAX_THREADS) {
    // never drop the active thread
    const index = store.threads.findIndex((t) => t.id !== store.activeThreadId)
    if (index < 0) break
    store.threads.splice(index, 1)
  }
  for (const thread of store.threads) {
    if (thread.tasks.length > MAX_TASKS_PER_THREAD) {
      thread.tasks.splice(0, thread.tasks.length - MAX_TASKS_PER_THREAD)
    }
  }
  return store
}

export function loadStore(dshSessionId) {
  const file = storePath(dshSessionId)
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (raw && raw.dshSessionId === String(dshSessionId) && Array.isArray(raw.threads)) {
      return normalizeStore(raw)
    }
  } catch {
    /* missing or corrupt: start clean rather than fail the tool call */
  }
  return createEmptyStore(dshSessionId)
}

export function saveStore(store) {
  const file = storePath(store.dshSessionId)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  store.updatedAt = new Date().toISOString()
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return file
}

/** Remove a persisted session file (used by tests and explicit cleanup). */
export function deleteStore(dshSessionId) {
  try {
    fs.unlinkSync(storePath(dshSessionId))
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------------------------
// ACP update reducer. Pure function on one task so it can be unit-tested without a process.

function clipText(value, limit) {
  const s = String(value === undefined || value === null ? '' : value)
  if (s.length <= limit) return { text: s, clipped: false }
  // No user-visible Chinese in persisted data: the panel adds the localized truncation
  // hint from the `truncated` / `rawInputTruncated` flags (Kimi review D1).
  return { text: s.slice(0, Math.max(0, limit)), clipped: true }
}

function toolContentSummary(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'content' && item.content && item.content.type === 'text') {
      parts.push(item.content.text)
    } else if (item.type === 'diff') {
      parts.push(`[diff] ${item.path || ''}\n--- ${item.oldText || ''}\n+++ ${item.newText || ''}`)
    } else if (item.type === 'terminal') {
      parts.push(`[terminal ${item.terminalId || ''}]`)
    }
  }
  const joined = parts.join('\n')
  return joined.length > MAX_TOOL_TEXT ? joined.slice(0, MAX_TOOL_TEXT) : joined
}

function shrinkTextFields(value, budget) {
  let remaining = Math.max(0, budget)
  const clip = (text) => {
    const s = String(text || '')
    if (remaining <= 0) return { value: '', clipped: s.length > 0 }
    if (s.length <= remaining) {
      remaining -= s.length
      return { value: s, clipped: false }
    }
    const out = s.slice(0, remaining)
    remaining = 0
    return { value: out, clipped: true }
  }
  const items = Array.isArray(value) ? value : []
  const out = []
  let clipped = false
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'content' && item.content && item.content.type === 'text') {
      const c = clip(item.content.text)
      clipped = clipped || c.clipped
      // Keep only known fields: spreading arbitrary extra fields would bypass the budget.
      out.push({ type: 'content', content: { type: 'text', text: c.value } })
    } else if (item.type === 'diff') {
      const p = clip(String(item.path || ''))
      const oldT = clip(item.oldText || '')
      const newT = clip(item.newText || '')
      clipped = clipped || p.clipped || oldT.clipped || newT.clipped
      out.push({ type: 'diff', path: p.value, oldText: oldT.value, newText: newT.value })
    } else if (item.type === 'terminal') {
      // terminal.content is not kept by the panel; dropping it still counts as truncation.
      if (item.content !== undefined) clipped = true
      out.push({ type: 'terminal', terminalId: String(item.terminalId || '').slice(0, 200) })
    } else {
      const json = (() => {
        try { return JSON.stringify(item) } catch { return '' }
      })()
      const c = clip(json)
      clipped = clipped || c.clipped
      // Keep only the clipped text: spreading arbitrary unknown fields would bypass the
      // budget accounting (Kimi review S1).
      out.push({ type: String(item.type || 'unknown'), _text: c.value })
    }
  }
  return { content: out, clipped }
}

/**
 * Last-resort content representation: one plain text item whose serialized JSON is proven
 * to fit MAX_TOOL_CONTENT_JSON (structure overhead included). shrinkTextFields() alone can
 * still overflow with many items or extra per-item overhead (Kimi round-2 S3).
 */
function fallbackContent(rawContent) {
  let source = toolContentSummary(rawContent)
  if (!source) {
    try {
      source = typeof rawContent === 'string' ? rawContent : (JSON.stringify(rawContent) || '')
    } catch {
      source = String(rawContent)
    }
  }
  const first = Array.isArray(rawContent) ? rawContent.find((it) => it && typeof it === 'object') : null
  const firstType = first && first.type ? String(first.type) : 'content'
  // Keep the original type tag so callers can still tell what kind of item was collapsed.
  const item = { type: firstType, _text: '', _omitted: true }
  let lo = 0
  let hi = Math.min(source.length, MAX_TOOL_CONTENT_JSON)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    item._text = source.slice(0, mid)
    if (jsonLen([item]) <= MAX_TOOL_CONTENT_JSON) lo = mid
    else hi = mid - 1
  }
  item._text = source.slice(0, lo)
  return [item]
}

function capRawInput(rawInput) {
  if (rawInput === undefined || rawInput === null) return { value: rawInput, text: '', truncated: false }
  let text = ''
  try {
    text = typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput)
  } catch {
    text = String(rawInput)
  }
  if (text.length <= MAX_TOOL_RAW_INPUT) return { value: rawInput, text, truncated: false }
  return { value: undefined, text: text.slice(0, MAX_TOOL_RAW_INPUT), truncated: true }
}

function normalizeToolCall(update, previous) {
  const base = previous || {}
  const prevStatus = base.status || 'pending'
  const incomingStatus = update.status !== undefined ? update.status : prevStatus
  // Terminal tool states are sticky: a late or duplicated update must never turn a finished
  // tool back into pending/in_progress (Kimi review S2).
  const status = TOOL_TERMINAL_STATUSES.has(prevStatus) ? prevStatus : incomingStatus

  // Detail is only recomputed when this update actually carries content. A status-only or
  // title-only update keeps the previously captured content AND its truncation markers.
  let content = base.content
  let contentText = typeof base.contentText === 'string' ? base.contentText : ''
  let contentClipped = false
  let contentOmitted = Boolean(base.omittedDetail)
  if (update.content !== undefined) {
    const rawContent = update.content
    contentOmitted = false
    const capped = capContent(rawContent)
    content = capped.content
    contentClipped = capped.clipped
    const summary = clipText(toolContentSummary(rawContent), MAX_TOOL_TEXT)
    contentText = summary.text
    contentClipped = contentClipped || summary.clipped
  }

  // rawInputText is the single display/copy source; rawInput is kept only when small.
  // A status-only tool_call_update omits rawInput: keep the captured text instead of clearing
  // it (a later update must never wipe details an earlier update delivered).
  let rawInput
  let rawInputText
  let rawInputTruncated
  if (update.rawInput !== undefined) {
    const rawInputCap = capRawInput(update.rawInput)
    rawInputText = rawInputCap.text
    rawInput = rawInputCap.truncated ? undefined : rawInputCap.value
    rawInputTruncated = rawInputCap.truncated
  } else {
    rawInput = base.rawInput
    rawInputText = base.rawInputText !== undefined
      ? base.rawInputText
      : (base.rawInput !== undefined && base.rawInput !== null ? capRawInput(base.rawInput).text : '')
    rawInputTruncated = Boolean(base.rawInputTruncated)
  }
  return {
    toolCallId: update.toolCallId || base.toolCallId || newId('tool'),
    title: update.title !== undefined ? update.title : base.title || '',
    kind: update.kind !== undefined ? update.kind : base.kind || '',
    status,
    rawInput,
    rawInputText,
    rawInputTruncated,
    content: content !== undefined ? content : base.content,
    contentText,
    locations: update.locations !== undefined ? update.locations : base.locations,
    startedAt: base.startedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    truncated: Boolean(contentClipped || rawInputTruncated || base.truncated),
    omittedDetail: contentOmitted,
  }
}

/**
 * Enforce the per-tool serialized content cap (Kimi review round 3, S3). A large content is
 * first shrunk field-by-field and then, if unknown shapes still exceed the cap, collapsed to
 * the bounded fallback representation. The result is always re-measured by JSON length.
 */
function capContent(rawContent) {
  let content = rawContent
  let clipped = false
  let json = ''
  try {
    json = JSON.stringify(rawContent === undefined ? null : rawContent)
  } catch {
    return { content: undefined, clipped: true }
  }
  if (json && json.length > MAX_TOOL_CONTENT_JSON) {
    const shrunk = shrinkTextFields(rawContent, MAX_TOOL_CONTENT_JSON)
    content = shrunk.content
    clipped = shrunk.clipped
    if (jsonLen(content) > MAX_TOOL_CONTENT_JSON) {
      content = fallbackContent(rawContent)
      clipped = true
    }
  }
  return { content, clipped }
}

/**
 * Strip localized omission copy that old v0.4.1 builds wrote into persisted tool details
 * and marker titles, and back-fill the structured `omittedCount` from the old title.
 * New writes never store user-visible copy, so this is a no-op for current records.
 */
function sanitizeLegacyOmission(tool) {
  const next = { ...tool }
  // Only a genuinely stripped legacy record may have its copy rewritten. A normal tool
  // whose output legitimately ends with the same phrase keeps its text untouched (round 5).
  // Early v0.4.1 stores predate `omittedDetail`, so accept either the explicit flag or the
  // old "truncated + details cleared" shape.
  const legacyOmitted = typeof next.contentText === 'string'
    && LEGACY_OMIT_SUFFIX.test(next.contentText)
    && next.content === undefined
    && (next.rawInputText === '' || next.rawInputText === undefined)
    && (next.omittedDetail === true || next.truncated === true)
  if (legacyOmitted) {
    next.contentText = next.contentText.replace(LEGACY_OMIT_SUFFIX, '')
  }
  if (next.kind === 'omitted' && next.omitted) {
    if (next.omittedCount === undefined || next.omittedCount === null) {
      const match = typeof next.title === 'string' ? next.title.match(LEGACY_OMIT_COUNT) : null
      next.omittedCount = match ? Number(match[1]) : 0
    }
    next.title = ''
  }
  return next
}

/** Normalize one persisted tool entry from any plugin version (v0.4.0 has no rawInputText). */
function migrateLegacyTool(tool) {
  if (tool.rawInputText !== undefined || tool.rawInputTruncated !== undefined) {
    const raw = tool.rawInput
    const rawText = tool.rawInputText !== undefined
      ? String(tool.rawInputText)
      : (raw !== undefined && raw !== null ? capRawInput(raw).text : '')
    // Persisted v0.4.1 stores may predate the single-content cap: re-cap them on load so an
    // unknown content shape cannot keep the whole store oversized (Kimi review round 3, S3).
    let content = tool.content
    let truncated = Boolean(tool.truncated)
    if (content !== undefined && jsonLen(content) > MAX_TOOL_CONTENT_JSON) {
      const capped = capContent(content)
      content = capped.content
      truncated = true
    }
    const hasContentText = typeof tool.contentText === 'string' && tool.contentText.length > 0
    return sanitizeLegacyOmission({
      ...tool,
      status: tool.status || 'pending',
      content,
      rawInputText: rawText,
      rawInputTruncated: Boolean(tool.rawInputTruncated),
      contentText: hasContentText ? tool.contentText : toolContentSummary(tool.content),
      truncated,
      omittedDetail: Boolean(tool.omittedDetail),
    })
  }
  return sanitizeLegacyOmission(normalizeToolCall(tool, null))
}

/** Strip the heavy details of one tool while keeping a readable preview. */
function stripToolDetail(tool) {
  const prefix = String(tool.contentText || '').slice(0, 200).trim()
  return {
    ...tool,
    rawInput: undefined,
    content: undefined,
    rawInputText: '',
    // Structured flag only; the panel renders the localized omission hint (Kimi review D1).
    contentText: prefix,
    truncated: true,
    omittedDetail: true,
  }
}

function jsonLen(value) {
  try {
    return JSON.stringify(value).length
  } catch {
    return 0
  }
}

/**
 * Enforce a REAL cap on the whole task.tools array (Kimi review S1): count the serialized
 * JSON, strip the oldest tools' details first, then drop oldest entries with a visible
 * omission marker if even stripped entries do not fit. The newest tool is never dropped
 * unless it alone exceeds the cap. Returns the list of tool objects that were modified.
 *
 * Round-2 S2/S3 rules:
 *   - Evicted tools leave a bounded tombstone (`task.evictedTools`), so a late pending
 *     tool_call cannot recreate an entry that budget already dropped.
 *   - An existing omission marker carries a machine-readable `omittedCount` that is added
 *     to newly evicted tools, so the count grows monotonically across budget passes.
 *   - The marker stores no user-visible text; the panel renders it via locale.
 */
export function enforceTaskToolBudget(task) {
  const tools = Array.isArray(task.tools) ? task.tools : []
  if (!tools.length) return []
  if (!Array.isArray(task.evictedTools)) task.evictedTools = []
  const cap = MAX_TASK_TOOL_CHARS
  const changed = []
  let dropped = 0
  const items = []
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object') {
      changed.push(tool)
      continue
    }
    if (tool.kind === 'omitted' && tool.omitted) {
      // Carry the previously omitted count forward (Kimi review S3).
      dropped += Number(tool.omittedCount) || 0
      continue
    }
    items.push(tool)
  }
  const rememberEvicted = (tool) => {
    const id = tool && tool.toolCallId
    if (!id) return
    // Only terminal tools are tombstoned; a tombstone would otherwise swallow the later
    // completion update of a still-running tool (Kimi review round 3, S2).
    if (!TOOL_TERMINAL_STATUSES.has(tool.status || 'pending')) return
    const list = task.evictedTools
    if (!list.some((entry) => entry && entry.toolCallId === id)) {
      list.push({ toolCallId: id, status: tool.status || 'pending' })
    }
    while (list.length > MAX_EVICTED_TOOL_TOMBSTONES) list.shift()
  }
  const kept = []
  let keptLen = 2 // "[]"
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const tool = items[i]
    const fullLen = jsonLen(tool)
    const withFull = keptLen + fullLen + (kept.length ? 1 : 0)
    if (withFull <= cap) {
      kept.unshift(tool)
      keptLen = withFull
      continue
    }
    const stripped = stripToolDetail(tool)
    const strippedLen = jsonLen(stripped)
    const withStripped = keptLen + strippedLen + (kept.length ? 1 : 0)
    if (withStripped <= cap) {
      kept.unshift(stripped)
      keptLen = withStripped
      changed.push(stripped)
      continue
    }
    dropped += 1
    rememberEvicted(tool)
    changed.push(tool)
  }
  if (dropped > 0) {
    const markerFor = (n) => ({
      toolCallId: 'omitted',
      title: '',
      kind: 'omitted',
      status: 'completed',
      truncated: true,
      omitted: true,
      omittedCount: n,
      omittedDetail: true,
      rawInputText: '',
      contentText: '',
      content: [],
    })
    let marker = markerFor(dropped)
    let markerLen = jsonLen(marker)
    while (kept.length && keptLen + markerLen + 1 > cap) {
      const removed = kept.shift()
      keptLen -= jsonLen(removed) + (kept.length ? 1 : 0)
      dropped += 1
      rememberEvicted(removed)
      changed.push(removed)
      marker = markerFor(dropped)
      markerLen = jsonLen(marker)
    }
    if (keptLen + markerLen + (kept.length ? 1 : 0) <= cap) {
      kept.unshift(marker)
      changed.push(marker)
      keptLen += markerLen + (kept.length ? 1 : 0)
    }
  }
  task.tools = kept
  return changed
}

/**
 * Apply one `session/update` payload to a task.
 * Returns a list of panel events; the manager is responsible for broadcasting them.
 */
export function applySessionUpdate(task, update) {
  const events = []
  if (!update || typeof update !== 'object') return events
  const kind = update.sessionUpdate
  switch (kind) {
    case 'agent_message_chunk': {
      const text = update.content && update.content.type === 'text' ? String(update.content.text || '') : ''
      if (!text) return events
      task.resultText = (task.resultText || '') + text
      task.updatedAt = new Date().toISOString()
      events.push({ type: 'delta', kind: 'text', text, messageId: update.messageId || null })
      break
    }
    case 'agent_thought_chunk': {
      const text = update.content && update.content.type === 'text' ? String(update.content.text || '') : ''
      if (!text) return events
      task.thinkingText = (task.thinkingText || '') + text
      task.updatedAt = new Date().toISOString()
      events.push({ type: 'delta', kind: 'thinking', text, messageId: update.messageId || null })
      break
    }
    case 'tool_call':
    case 'tool_call_update': {
      const index = task.tools.findIndex((tool) => tool.toolCallId === update.toolCallId)
      let current
      if (index >= 0) {
        task.tools[index] = normalizeToolCall(update, task.tools[index])
        current = task.tools[index]
      } else {
        // A late initial event for an already-evicted tool must not resurrect it as a new
        // pending row (Kimi review S2); the eviction marker already accounts for it.
        const tombstoned = Array.isArray(task.evictedTools)
          && task.evictedTools.some((entry) => entry && entry.toolCallId === update.toolCallId)
        if (tombstoned) return events
        // A tool_call_update may arrive before its initial tool_call (or without one at all).
        // Create the entry from the update so later tool_call/tool_call_update merge into it
        // instead of dropping details.
        current = normalizeToolCall(update, null)
        task.tools.push(current)
      }
      const changed = enforceTaskToolBudget(task)
      if (changed.length > 0) {
        // Budget eviction touched older tools too: send the whole settled list so every
        // subscriber (and a reconnecting one) converges without a stale earlier tool.
        events.push({ type: 'tools', tools: task.tools })
      } else {
        events.push({ type: 'tool', tool: current })
      }
      task.updatedAt = new Date().toISOString()
      break
    }
    case 'plan': {
      task.plan = {
        entries: Array.isArray(update.entries) ? update.entries : [],
        updatedAt: new Date().toISOString(),
      }
      task.updatedAt = new Date().toISOString()
      events.push({ type: 'plan', plan: task.plan })
      break
    }
    case 'usage_update': {
      task.usage = { used: Number(update.used) || 0, size: Number(update.size) || 0 }
      events.push({ type: 'usage', usage: task.usage })
      break
    }
    case 'config_option_update':
      events.push({ type: 'config', configOptions: update.configOptions || [] })
      break
    case 'current_mode_update':
      events.push({ type: 'mode', currentModeId: update.currentModeId || '' })
      break
    case 'session_info_update':
      if (update.title) {
        task.acpTitle = String(update.title)
        events.push({ type: 'title', title: task.acpTitle })
      }
      break
    case 'available_commands_update':
      events.push({ type: 'commands', commands: update.availableCommands || [] })
      break
    case 'notice':
      events.push({ type: 'notice', level: update.level || 'info', text: update.message || update.text || '' })
      break
    default:
      break
  }
  return events
}

export function startAttempt(task, source) {
  task.attempt = (task.attempt || 0) + 1
  const attempt = {
    attempt: task.attempt,
    createdAt: new Date().toISOString(),
    startedAt: null,
    endedAt: null,
    status: 'queued',
    stopReason: null,
    error: null,
    resultText: '',
    source: source || task.source,
  }
  if (!Array.isArray(task.attempts)) task.attempts = []
  task.attempts.push(attempt)
  return attempt
}

export function currentAttempt(task) {
  if (!Array.isArray(task.attempts) || task.attempts.length === 0) return null
  return task.attempts[task.attempts.length - 1]
}
