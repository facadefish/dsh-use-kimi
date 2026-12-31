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

/** Rewrite impossible live states after a host restart and keep the store bounded. */
export function normalizeStore(store) {
  if (!store || typeof store !== 'object') return store
  for (const thread of store.threads || []) {
    if (!Array.isArray(thread.tasks)) thread.tasks = []
    for (const task of thread.tasks) {
      if (!task.rootTaskId) task.rootTaskId = task.id
      if (!Number.isInteger(task.revision) || task.revision < 1) task.revision = 1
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
  return { text: `${s.slice(0, Math.max(0, limit))}\n…（已截断）`, clipped: true }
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
  return joined.length > MAX_TOOL_TEXT ? `${joined.slice(0, MAX_TOOL_TEXT)}\n…（摘要已截断）` : joined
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
      out.push({ ...item, content: { ...item.content, text: c.value } })
    } else if (item.type === 'diff') {
      const head = clip(`${item.path || ''}\n---\n`)
      const oldT = clip(item.oldText || '')
      const newT = clip(item.newText || '')
      clipped = clipped || oldT.clipped || newT.clipped || head.clipped
      out.push({ ...item, oldText: oldT.value, newText: newT.value })
    } else if (item.type === 'terminal') {
      out.push(item)
    } else {
      const json = (() => {
        try { return JSON.stringify(item) } catch { return '' }
      })()
      const c = clip(json)
      clipped = clipped || c.clipped
      out.push({ ...item, _text: c.value })
    }
  }
  return { content: out, clipped }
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
  const rawContent = update.content !== undefined ? update.content : base.content
  let content = rawContent
  let contentClipped = false
  try {
    const json = JSON.stringify(rawContent === undefined ? null : rawContent)
    if (json && json.length > MAX_TOOL_CONTENT_JSON) {
      const shrunk = shrinkTextFields(rawContent, MAX_TOOL_CONTENT_JSON)
      content = shrunk.content
      contentClipped = shrunk.clipped
    }
  } catch {
    content = undefined
  }
  const summaryRaw = toolContentSummary(rawContent)
  const summary = clipText(summaryRaw, MAX_TOOL_TEXT)
  // rawInputText is the single display/copy source; rawInput is kept only when small.
  // A status-only tool_call_update omits rawInput: keep the captured text instead of clearing
  // it (a later update must never wipe details an earlier update delivered).
  let rawInput
  let rawInputText
  let rawInputTruncated
  if (update.rawInput !== undefined) {
    const rawInputCap = capRawInput(update.rawInput)
    rawInputText = rawInputCap.truncated ? `${rawInputCap.text}\n…（参数已截断）` : rawInputCap.text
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
    status: update.status !== undefined ? update.status : base.status || 'pending',
    rawInput,
    rawInputText,
    rawInputTruncated,
    content: content !== undefined ? content : base.content,
    contentText: summary.text,
    locations: update.locations !== undefined ? update.locations : base.locations,
    startedAt: base.startedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    truncated: Boolean(summary.clipped || contentClipped || base.truncated),
  }
}

/** Keep the total tool trace of one task under MAX_TASK_TOOL_CHARS: drop details of the
 *  oldest tools first, never the newest one, and mark them truncated for the UI. */
function enforceTaskToolBudget(task) {
  const tools = Array.isArray(task.tools) ? task.tools : []
  if (!tools.length) return
  let total = 0
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    const tool = tools[i]
    const textLen = (tool.contentText || '').length + (tool.rawInputText || '').length
    if (i === tools.length - 1) {
      total += textLen
      continue
    }
    if (total + textLen > MAX_TASK_TOOL_CHARS) {
      tool.content = undefined
      tool.rawInput = undefined
      tool.rawInputText = ''
      tool.contentText = `${String(tool.contentText || '').slice(0, 200)}\n…（较旧工具详情已省略）`
      tool.truncated = true
      total += tool.contentText.length
    } else {
      total += textLen
    }
  }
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
      if (index >= 0) {
        task.tools[index] = normalizeToolCall(update, task.tools[index])
        enforceTaskToolBudget(task)
        events.push({ type: 'tool', tool: task.tools[index] })
      } else {
        // A tool_call_update may arrive before its initial tool_call (or without one at all).
        // Create the entry from the update so later tool_call/tool_call_update merge into it
        // instead of dropping details.
        const tool = normalizeToolCall(update, null)
        task.tools.push(tool)
        enforceTaskToolBudget(task)
        events.push({ type: 'tool', tool })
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
