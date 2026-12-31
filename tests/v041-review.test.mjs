/**
 * tests/v041-review.test.mjs — regression tests for the v0.4.1 review fixes:
 * S1 model-facing queue/timeout rendering, S2 sticky tool terminal states,
 * S3 real tool-trace budget + full-list broadcast, S4 legacy resendOf chain migration,
 * S5 reviewer tab seam, D1 locale parity / theme colors.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-use-kimi-review-'))
const work = path.join(root, 'work')
fs.mkdirSync(work, { recursive: true })
process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-home')
process.env.KIMI_CODE_HOME = path.join(root, 'kimi-home')

const threads = await import('../lib/threads.js')
const { registerTools } = await import('../lib/tools.js')
const { KimiManager } = await import('../lib/manager.js')
const { DEFAULT_SETTINGS } = await import('../lib/settings.js')

const clientSource = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// ------------------------------------------------------------------ S1 renderer
test('S1: model-facing followup/handoff/wait renderings expose queue, busy and timeout facts', () => {
  const defs = {}
  registerTools({ tools: { register(def) { defs[def.name] = def; return () => {} } } }, {})
  const render = (name, value) => defs[name].output.render({}, value)[0].text
  const running = { taskId: 't2', status: 'running', title: '追问', resultText: '' }
  const busy = render('kimi_followup', { task: { ...running, status: 'queued' }, busy: true, queuePosition: 2, blockedByTaskId: 't1', status: 'queued' })
  assert.match(busy, /线程正忙：追问已排队（第 2 位，等待任务 t1）/u)
  assert.match(busy, /\[排队中\]/u)
  const timedOut = render('kimi_wait', { task: running, timedOut: true })
  assert.match(timedOut, /等待超时/u)
  assert.match(timedOut, /不是失败/u)
  assert.match(render('kimi_handoff', { task: { taskId: 't3', status: 'completed', title: '评审', resultText: '结论' } }), /结论/u)
})

// ------------------------------------------------------------------ S2 + S3 threads
test('S2: a late tool_call(pending) cannot downgrade a finished tool', () => {
  const store = threads.createEmptyStore('sess-s2')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Shell', kind: 'execute', status: 'completed',
    rawInput: { cmd: 'ls' }, content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
  })
  threads.applySessionUpdate(task, { sessionUpdate: 'tool_call', toolCallId: 'c1', status: 'pending', title: 'Shell late' })
  assert.equal(task.tools[0].status, 'completed')
  assert.equal(task.tools[0].contentText, 'ok')
  assert.equal(task.tools[0].title, 'Shell late')
  // same for failed
  threads.applySessionUpdate(task, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' })
  threads.applySessionUpdate(task, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' })
  assert.equal(task.tools[0].status, 'completed')
})

test('S3: tool budget caps serialized size even with unknown content types and broadcasts full list', () => {
  const store = threads.createEmptyStore('sess-s3')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'u1', title: 'Unknown', kind: 'fetch', status: 'completed',
    rawInput: 'r'.repeat(threads.MAX_TOOL_RAW_INPUT + 2000),
    content: [{ type: 'mystery', huge: 'q'.repeat(threads.MAX_TOOL_CONTENT_JSON + 5000), nested: { blob: 'w'.repeat(5000) } }],
  })
  const u1 = task.tools[0]
  assert.ok(JSON.stringify(u1.content).length <= threads.MAX_TOOL_CONTENT_JSON + 2000)
  assert.equal(u1.content[0].type, 'mystery')
  assert.equal(u1.content[0].huge, undefined, 'unknown fields must not survive budget computation')
  assert.equal(u1.content[0].nested, undefined)
  assert.equal(typeof u1.content[0]._text, 'string')
  assert.ok(u1.rawInputText.length <= threads.MAX_TOOL_RAW_INPUT + 20)

  let sawToolsEvent = false
  let lastEvents = []
  for (let i = 0; i < 40; i += 1) {
    lastEvents = threads.applySessionUpdate(task, {
      sessionUpdate: 'tool_call', toolCallId: `b${i}`, title: `T${i}`, kind: 'execute', status: 'completed',
      rawInput: { data: 'z'.repeat(5000) },
      content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(6000) } }],
    })
    if (lastEvents.some((e) => e.type === 'tools')) sawToolsEvent = true
  }
  assert.equal(sawToolsEvent, true, 'budget eviction must emit a full tools event')
  const serialized = JSON.stringify(task.tools).length
  assert.ok(serialized <= threads.MAX_TASK_TOOL_CHARS, `serialized tools ${serialized} exceed cap`)
  const newest = task.tools[task.tools.length - 1]
  assert.ok(!newest.omittedDetail)
  assert.ok(newest.contentText.length > 5000, 'newest tool detail must be kept')
  const stripped = task.tools.filter((t) => t.omittedDetail)
  assert.ok(stripped.length > 0, 'older tools must be marked omitted')
  assert.ok(stripped.every((t) => t.omitted || /较旧工具详情已省略/.test(t.contentText)))
  const evicted = stripped.find((t) => !t.omitted)
  assert.ok(evicted, 'expected at least one detail-stripped (not aggregated) tool')
  // status-only update must not clear the omission marker
  threads.applySessionUpdate(task, { sessionUpdate: 'tool_call_update', toolCallId: evicted.toolCallId, status: 'completed' })
  const after = task.tools.find((t) => t.toolCallId === evicted.toolCallId)
  assert.equal(after.omittedDetail, true)
  assert.match(after.contentText, /较旧工具详情已省略/)
})

// ------------------------------------------------------------------ S3 manager broadcast
test('S3: manager broadcasts a tools event when budget eviction modifies older entries', async () => {
  const settings = { ...DEFAULT_SETTINGS, kimiBin: path.join(here, 'fake-kimi.cmd'), idleMinutes: 0, usagePollSeconds: 0, defaultCwd: work }
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  const threadSummary = mgr.createThread('sess-broadcast', { cwd: work })
  const sr = mgr.getSession('sess-broadcast')
  const thread = threads.findThread(sr.store, threadSummary.id)
  const task = threads.createTask(thread, { prompt: 'p', source: 'panel' })
  task.status = 'running'
  const rt = mgr.getRuntime(sr, thread)
  rt.acpSessionId = 'acp-test'
  rt.activeTaskId = task.id
  const events = []
  const fakeRes = { writableEnded: false, write(s) { events.push(JSON.parse(s.replace(/^data: /, ''))); return true } }
  mgr.subscribers.set(fakeRes, 'sess-broadcast')
  const send = (update) => mgr.onSessionUpdate('sess-broadcast', { sessionId: 'acp-test', update: { sessionUpdate: 'tool_call', status: 'completed', kind: 'execute', ...update } })
  for (let i = 0; i < 40; i += 1) send({ toolCallId: `bt${i}`, title: `T${i}`, rawInput: { d: 'z'.repeat(5000) }, content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(6000) } }] })
  const toolsEvents = events.filter((e) => e.type === 'tools')
  assert.ok(toolsEvents.length >= 1, 'expected at least one full tools broadcast')
  const last = toolsEvents[toolsEvents.length - 1]
  assert.equal(last.taskId, task.id)
  assert.equal(last.threadId, thread.id)
  assert.ok(Array.isArray(last.tools) && last.tools.length > 0)
  assert.ok(last.tools.some((t) => t.omittedDetail), 'broadcast list must carry the omission flags')
  assert.ok(JSON.stringify(last.tools).length <= threads.MAX_TASK_TOOL_CHARS)
  await mgr.stop()
})

// ------------------------------------------------------------------ S4 legacy resend chains
test('S4: legacy resendOf chains become one root family with revisions v1/v2/v3 and next resend is v4', async () => {
  const store = threads.createEmptyStore('sess-s4')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const mk = (id, seq, resendOf) => ({
    id, seq, title: id, prompt: `prompt-${id}`, resultText: `result-${id}`, status: 'completed',
    createdAt: `2026-01-0${seq}T00:00:00.000Z`, updatedAt: `2026-01-0${seq}T00:00:00.000Z`,
    tools: [], attempts: [], resendOf, source: 'panel',
  })
  th.tasks = [
    mk('a', 1, null), mk('b', 2, 'a'), mk('c', 3, 'b'),
    mk('orphan', 4, 'missing'),
    mk('x', 5, 'y'), mk('y', 6, 'x'),
  ]
  const before = JSON.parse(JSON.stringify(th.tasks))
  threads.normalizeStore(store)
  const byId = Object.fromEntries(th.tasks.map((t) => [t.id, t]))
  assert.equal(byId.a.rootTaskId, 'a'); assert.equal(byId.a.revision, 1)
  assert.equal(byId.b.rootTaskId, 'a'); assert.equal(byId.b.revision, 2)
  assert.equal(byId.c.rootTaskId, 'a'); assert.equal(byId.c.revision, 3)
  assert.equal(byId.orphan.rootTaskId, 'orphan'); assert.equal(byId.orphan.revision, 1)
  // cycle: earliest seq (x=5) is cut; x is v1 and y is v2 under root x
  assert.equal(byId.x.resendOf, null)
  assert.equal(byId.x.rootTaskId, 'x'); assert.equal(byId.x.revision, 1)
  assert.equal(byId.y.rootTaskId, 'x'); assert.equal(byId.y.revision, 2)
  // prompts/results/ids untouched
  for (const old of before) {
    const now = byId[old.id]
    assert.equal(now.prompt, old.prompt); assert.equal(now.resultText, old.resultText); assert.equal(now.id, old.id)
  }
  const settings = { ...DEFAULT_SETTINGS, kimiBin: path.join(here, 'fake-kimi.cmd'), idleMinutes: 0, usagePollSeconds: 0, defaultCwd: work }
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  const sr = mgr.getSession('sess-s4')
  const stored = threads.loadStore('sess-s4')
  stored.threads = [th]
  stored.activeThreadId = th.id
  threads.saveStore(stored)
  sr.store = stored
  mgr.pump = () => {}
  const res = mgr.resendTask('sess-s4', 'c', { prompt: 'prompt-c2' })
  assert.equal(res.task.resendOf, 'c')
  assert.equal(res.task.rootTaskId, 'a')
  assert.equal(res.task.revision, 4)
  assert.equal(byId.c.prompt, 'prompt-c')
  assert.equal(byId.c.resultText, 'result-c')
  threads.saveStore(store)
  await mgr.stop()
})

// ------------------------------------------------------------------ S5 + D1 client contract
test('S5: reviewer tab row is an independent static seam and separate from thread chips', () => {
  assert.match(clientSource, /const REVIEWERS = \[\{ id: 'kimi', labelKey: 'reviewer\.kimi' \}\]/)
  assert.match(clientSource, /const \[activeReviewer, setActiveReviewer\] = useState\('kimi'\)/)
  assert.match(clientSource, /const reviewerRow = h\('div', \{ className: 'duk-reviewers', role: 'tablist'/)
  assert.match(clientSource, /className: `duk-reviewer-tab \$\{activeReviewer === r\.id \? 'active' : ''\}`/)
  assert.match(clientSource, /setActiveReviewer\(r\.id\)/)
  const ret = clientSource.slice(clientSource.lastIndexOf('return h(\'div\', { className: \'duk-root\' }'))
  assert.match(ret, /head,\s*settingsPanel,\s*h\(UsageStrip,[\s\S]*?\),\s*reviewerRow,\s*threadRow,\s*configRow,/)
  // no reviewer label inside the config row anymore
  const configRowStart = clientSource.indexOf('const configRow = activeThread')
  const configRowEnd = clientSource.indexOf('const reviewerRow =')
  assert.ok(configRowStart > 0 && configRowEnd > configRowStart)
  assert.ok(!/评审者/.test(clientSource.slice(configRowStart, configRowEnd)))
})

test('D1: ZH and EN dictionaries have identical keys and include the new v0.4.1 keys', () => {
  const zhStart = clientSource.indexOf('const ZH = {')
  const enStart = clientSource.indexOf('const EN = {')
  const zhEnd = clientSource.indexOf('\n    }', zhStart)
  const enEnd = clientSource.indexOf('\n    }', enStart)
  assert.ok(zhStart > 0 && enStart > zhStart && zhEnd > zhStart && enEnd > enStart)
  const keysOf = (block) => [...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1])
  const zh = keysOf(clientSource.slice(zhStart, zhEnd))
  const en = keysOf(clientSource.slice(enStart, enEnd))
  assert.deepEqual([...new Set(zh)].sort(), [...new Set(en)].sort())
  for (const key of ['label.config.rollback.restored', 'label.tool.omitted', 'reviewer.hint', 'time.resetMinutes', 'btn.approveOnce', 'label.attempt', 'msg.confirmDelete']) {
    assert.ok(zh.includes(key), `missing key in ZH: ${key}`)
  }
  const body = clientSource.slice(enEnd)
  // No hardcoded color for error hints (Kimi review D1)
  assert.doesNotMatch(body, /\.duk-config-hint\.err[^}]*color:\s*#/)
})
