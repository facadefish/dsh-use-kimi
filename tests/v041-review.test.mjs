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
  assert.match(busy, /线程正忙：任务已排队（第 2 位，等待任务 t1）/u)
  assert.match(busy, /\[排队中\]/u)
  const timedOut = render('kimi_wait', { task: running, timedOut: true })
  assert.match(timedOut, /等待超时/u)
  assert.match(timedOut, /不是失败/u)
  assert.match(render('kimi_handoff', { task: { taskId: 't3', status: 'completed', title: '评审', resultText: '结论' } }), /结论/u)
})

test('S1: execute() reports queued-at-submit then running-after-wait from current status, not stale busy', async () => {
  const defs = {}
  const waits = []
  const stub = {
    submitTask() { return { task: { id: 't1' }, thread: { id: 'th1' } } },
    followupTask() {
      return { task: { id: 't2' }, thread: { id: 'th1' }, busy: true, blockedByTaskId: 't1', queuePosition: 2, status: 'queued' }
    },
    selectThread() {},
    waitTaskForTool(sid, id, ms) {
      waits.push({ sid, id, ms })
      // Task started running while we waited, but the wait itself timed out (still working).
      return {
        ok: false,
        task: { taskId: id, status: 'running', title: 'q', resultText: '' },
        timedOut: true,
        busy: false,
        blockedByTaskId: null,
        queuePosition: 0,
      }
    },
    getTaskView() { throw new Error('getTaskView must not be used when wait > 0') },
  }
  registerTools({ tools: { register(def) { defs[def.name] = def; return () => {} } } }, stub)
  const exec = { agent: { id: 'sess-s1-exec' } }
  const follow = await defs.kimi_followup.execute({ taskId: 't1', prompt: '继续', wait: 5 }, exec)
  assert.equal(follow.status, 'running')
  assert.equal(follow.busy, false)
  assert.equal(follow.queuePosition, 0)
  assert.equal(follow.timedOut, true)
  const followText = defs.kimi_followup.output.render({}, follow)[0].text
  assert.match(followText, /等待超时/u)
  assert.doesNotMatch(followText, /尚未开始执行/u, 'a running task must not be reported as not started')
  const handoff = await defs.kimi_handoff.execute({ prompt: '评审', wait: 5 }, exec)
  assert.equal(handoff.status, 'running')
  assert.equal(handoff.busy, false)
  assert.equal(handoff.queuePosition, 0)
  assert.equal(waits.length, 2)
  assert.equal(waits[0].id, 't2')
  assert.equal(waits[1].id, 't1')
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

test('S2: evicted terminal tools get tombstones and a late pending tool_call cannot resurrect them', () => {
  const store = threads.createEmptyStore('sess-s2-evicted')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'old-done', title: 'Done', kind: 'execute', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
  })
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'old-failed', title: 'Failed', kind: 'execute', status: 'failed',
    content: [{ type: 'content', content: { type: 'text', text: 'boom' } }],
  })
  for (let i = 0; i < 60; i += 1) {
    threads.applySessionUpdate(task, {
      sessionUpdate: 'tool_call', toolCallId: `big${i}`, title: `Big${i}`, kind: 'execute', status: 'completed',
      rawInput: { data: 'z'.repeat(5000) },
      content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(6000) } }],
    })
  }
  assert.ok(!task.tools.some((t) => t.toolCallId === 'old-done'), 'old completed tool must be evicted')
  assert.ok(!task.tools.some((t) => t.toolCallId === 'old-failed'), 'old failed tool must be evicted')
  const tomb = task.evictedTools.find((e) => e.toolCallId === 'old-done')
  assert.ok(tomb, 'evicted tool must leave a tombstone')
  assert.ok(task.evictedTools.length <= threads.MAX_EVICTED_TOOL_TOMBSTONES)
  const markerBefore = task.tools.find((t) => t.omitted)
  assert.ok(markerBefore && markerBefore.omittedCount > 0)
  const countBefore = markerBefore.omittedCount
  const lenBefore = task.tools.length
  for (const id of ['old-done', 'old-failed']) {
    threads.applySessionUpdate(task, { sessionUpdate: 'tool_call', toolCallId: id, status: 'pending', title: 'Late' })
    threads.applySessionUpdate(task, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress' })
  }
  assert.equal(task.tools.some((t) => t.toolCallId === 'old-done' || t.toolCallId === 'old-failed'), false, 'late pending events must not resurrect evicted tools')
  assert.equal(task.tools.length, lenBefore)
  assert.equal(task.tools.find((t) => t.omitted).omittedCount, countBefore)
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
  assert.ok(stripped.every((t) => t.omitted || (t.omittedDetail && !/较旧工具详情已省略/.test(t.contentText || ''))))
  const evicted = stripped.find((t) => !t.omitted)
  assert.ok(evicted, 'expected at least one detail-stripped (not aggregated) tool')
  // status-only update must not clear the omission marker
  threads.applySessionUpdate(task, { sessionUpdate: 'tool_call_update', toolCallId: evicted.toolCallId, status: 'completed' })
  const after = task.tools.find((t) => t.toolCallId === evicted.toolCallId)
  assert.equal(after.omittedDetail, true)
  assert.ok(!/较旧工具详情已省略/.test(after.contentText || ''), 'user-visible copy must not be persisted; the panel localizes it')
})

test('S3: oversized single terminal content is collapsed to a bounded fallback representation', () => {
  const store = threads.createEmptyStore('sess-s3-single')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'term', title: 'Term', kind: 'execute', status: 'completed',
    content: [{ type: 'terminal', terminalId: 'term-1', content: 'x'.repeat(40049) }],
  })
  const tool = task.tools[0]
  assert.ok(JSON.stringify(tool.content).length <= threads.MAX_TOOL_CONTENT_JSON,
    `content JSON ${JSON.stringify(tool.content).length} exceeds cap`)
  assert.equal(tool.content.length, 1)
  // Either the known terminal shape is reduced to terminalId or the fallback keeps only a
  // bounded _text excerpt; the 40049-char raw content must never survive.
  assert.ok(!JSON.stringify(tool.content).includes('x'.repeat(100)), 'oversized terminal content must not be retained')
  assert.equal(tool.truncated, true)
})

test('S3: aggregated omission count grows monotonically across budget passes', () => {
  const store = threads.createEmptyStore('sess-s3-count')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  let total = 0
  const push = (id) => {
    total += 1
    threads.applySessionUpdate(task, {
      sessionUpdate: 'tool_call', toolCallId: id, title: `T-${id}`, kind: 'execute', status: 'completed',
      rawInput: { data: 'z'.repeat(3000) },
      content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(4000) } }],
    })
  }
  for (let round = 0; round < 6; round += 1) {
    for (let i = 0; i < 40; i += 1) push(`r${round}-${i}`)
    const marker = task.tools.find((t) => t.kind === 'omitted' && t.omitted)
    if (marker) {
      const real = task.tools.length - 1
      assert.equal(marker.omittedCount, total - real, `round ${round}: omittedCount must account for every evicted tool`)
      assert.ok(JSON.stringify(task.tools).length <= threads.MAX_TASK_TOOL_CHARS)
      // re-running the budget pass must not reset or double the count
      threads.enforceTaskToolBudget(task)
      const markerAgain = task.tools.find((t) => t.kind === 'omitted' && t.omitted)
      assert.equal(markerAgain.omittedCount, total - real)
    }
  }
  const finalMarker = task.tools.find((t) => t.kind === 'omitted' && t.omitted)
  assert.ok(finalMarker && finalMarker.omittedCount > 100, 'expected a large aggregate count after multiple rounds')
  assert.equal(finalMarker.title, '', 'marker must not store user-visible Chinese copy')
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

test('S4: normalizeStore is idempotent and never rewrites an existing valid family or a trimmed source', () => {
  const store = threads.createEmptyStore('sess-s4-idem')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const mk = (id, seq, extra) => ({
    id, seq, title: id, prompt: `prompt-${id}`, resultText: '', status: 'completed',
    createdAt: `2026-01-0${seq}T00:00:00.000Z`, updatedAt: `2026-01-0${seq}T00:00:00.000Z`,
    tools: [], attempts: [], ...extra,
  })
  th.tasks = [
    // existing family with a trimmed parent: root/revision must stay untouched
    mk('kept', 1, { rootTaskId: 'root-x', revision: 5, resendOf: 'missing-parent' }),
    // child whose own resendOf points at an existing family: child gets its own rebuilt values from the parent family
    mk('child', 2, { resendOf: 'kept' }),
    // existing root with no resendOf keeps revision
    mk('root2', 3, { rootTaskId: 'root2', revision: 7 }),
  ]
  threads.normalizeStore(store)
  const first = JSON.parse(JSON.stringify(th.tasks))
  const byId = Object.fromEntries(first.map((t) => [t.id, t]))
  assert.equal(byId.kept.rootTaskId, 'root-x')
  assert.equal(byId.kept.revision, 5)
  assert.equal(byId.kept.resendOf, 'missing-parent')
  assert.equal(byId.child.rootTaskId, 'root-x')
  assert.equal(byId.child.revision, 6)
  assert.equal(byId.root2.rootTaskId, 'root2')
  assert.equal(byId.root2.revision, 7)
  threads.normalizeStore(store)
  assert.deepEqual(JSON.parse(JSON.stringify(th.tasks)), first, 'normalizeStore must be idempotent')
})

// ------------------------------------------------------------------ S5 + D1 client contract
test('S5: reviewer tab row is an independent static seam and separate from thread chips', () => {
  assert.match(clientSource, /const REVIEWERS = \[\{ id: 'kimi', labelKey: 'reviewer\.kimi' \}\]/)
  assert.match(clientSource, /const \[activeReviewer, setActiveReviewer\] = useState\('kimi'\)/)
  assert.match(clientSource, /const reviewerRow = h\('div', \{ className: 'duk-reviewers', role: 'tablist'/)
  assert.match(clientSource, /className: `duk-reviewer-tab \$\{activeReviewer === r\.id \? 'active' : ''\}`/)
  assert.match(clientSource, /setActiveReviewer\(r\.id\)/)
  const ret = clientSource.slice(clientSource.lastIndexOf('return h(\'div\', { className: \'duk-root\' }'))
  assert.match(ret, /head,\s*settingsPanel,\s*h\(UsageStrip,[\s\S]*?\),\s*reviewerRow,\s*threadRow,\s*(?:replayBar,\s*)?configRow,/)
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
  assert.ok(zh.includes('label.tool.omittedCount'), 'omission marker label must come from locale')
  const body = clientSource.slice(enEnd)
  // No hardcoded color for error hints (Kimi review D1)
  assert.doesNotMatch(body, /\.duk-config-hint\.err[^}]*color:\s*#/)
  assert.doesNotMatch(body, /\.duk-reviewer-tab[^}]*var\([^)]*#/, 'reviewer row must use theme variables without hex fallbacks')
  assert.match(clientSource, /isOmittedMarker[\s\S]*?label\.tool\.omittedCount/)
})

// ------------------------------------------------------------------ round-3 review fixes
test('S2 round 3: a non-terminal evicted tool is not tombstoned and still accepts its completion', () => {
  const store = threads.createEmptyStore('sess-s2-nonterminal')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'still-running', title: 'Long', kind: 'execute', status: 'in_progress',
    rawInput: { data: 'z'.repeat(5000) },
    content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(6000) } }],
  })
  for (let i = 0; i < 60; i += 1) {
    threads.applySessionUpdate(task, {
      sessionUpdate: 'tool_call', toolCallId: `done${i}`, title: `Done${i}`, kind: 'execute', status: 'completed',
      rawInput: { data: 'z'.repeat(5000) },
      content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(6000) } }],
    })
  }
  assert.ok(!task.tools.some((t) => t.toolCallId === 'still-running'), 'in-progress tool must have been evicted')
  assert.ok(!task.evictedTools.some((e) => e.toolCallId === 'still-running'), 'non-terminal eviction must not leave a tombstone')
  threads.applySessionUpdate(task, {
    sessionUpdate: 'tool_call_update', toolCallId: 'still-running', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'finished later' } }],
  })
  const recreated = task.tools.find((t) => t.toolCallId === 'still-running')
  assert.ok(recreated, 'late completion of a non-terminal evicted tool must be accepted')
  assert.equal(recreated.status, 'completed')
  assert.ok(!/较旧工具详情已省略/.test(recreated.contentText || ''))
})

test('S2 round 3: normalizeStore drops non-terminal tombstones and keeps terminal ones', () => {
  const store = threads.createEmptyStore('sess-s2-normalize')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  task.evictedTools = [
    { toolCallId: 'ok', status: 'completed' },
    { toolCallId: 'bad', status: 'in_progress' },
    { toolCallId: 'unknown', status: 'pending' },
    { status: 'completed' },
  ]
  threads.normalizeStore(store)
  assert.deepEqual(task.evictedTools.map((e) => e.toolCallId), ['ok'])
})

test('S2 round 3: seenByOtherTask and belongsToBackground also consult evictedTools', async () => {
  const settings = { ...DEFAULT_SETTINGS, kimiBin: path.join(here, 'fake-kimi.cmd'), idleMinutes: 0, usagePollSeconds: 0, defaultCwd: work }
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  const thread = {
    tasks: [
      { id: 't1', tools: [], evictedTools: [{ toolCallId: 'old1', status: 'completed' }] },
      { id: 't2', tools: [], evictedTools: [] },
    ],
    background: { tools: [], evictedTools: [{ toolCallId: 'bg1', status: 'completed' }] },
  }
  assert.equal(mgr.seenByOtherTask(thread, { sessionUpdate: 'tool_call', toolCallId: 'old1' }, thread.tasks[1]), true)
  // Background ownership is a separate branch checked before seenByOtherTask in the update flow.
  assert.equal(mgr.seenByOtherTask(thread, { sessionUpdate: 'tool_call', toolCallId: 'bg1' }, thread.tasks[1]), false)
  assert.equal(mgr.seenByOtherTask(thread, { sessionUpdate: 'tool_call', toolCallId: 'nobody' }, thread.tasks[1]), false)
  assert.equal(mgr.belongsToBackground(thread, { sessionUpdate: 'tool_call', toolCallId: 'bg1' }), true)
  assert.equal(mgr.belongsToBackground(thread, { sessionUpdate: 'tool_call', toolCallId: 'old1' }), false)
  await mgr.stop()
})

test('S3 round 3: normalizeStore re-caps oversized content on already-persisted v0.4.1 tools', () => {
  const store = threads.createEmptyStore('sess-s3-legacy-cap')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  task.tools = [{
    toolCallId: 'legacy1', title: 'Old', kind: 'fetch', status: 'completed',
    rawInputText: 'x', rawInputTruncated: false,
    content: [{ type: 'mystery', huge: 'q'.repeat(threads.MAX_TOOL_CONTENT_JSON + 5000), nested: { blob: 'w'.repeat(5000) } }],
    contentText: '', truncated: false, omittedDetail: false,
  }]
  threads.normalizeStore(store)
  const tool = task.tools[0]
  assert.ok(JSON.stringify(tool.content).length <= threads.MAX_TOOL_CONTENT_JSON,
    `legacy content JSON ${JSON.stringify(tool.content).length} exceeds cap`)
  assert.equal(tool.truncated, true)
  assert.equal(tool.content[0].type, 'mystery')
  assert.equal(tool.content[0].huge, undefined, 'oversized legacy content must not survive')
  assert.equal(tool.content[0].nested, undefined)
})

test('S2 round 4: background updates ignore tool ids tombstoned on any finished task', async () => {
  const settings = { ...DEFAULT_SETTINGS, kimiBin: path.join(here, 'fake-kimi.cmd'), idleMinutes: 0, usagePollSeconds: 0, defaultCwd: work }
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  const store = threads.createEmptyStore('sess-bg-tombstone')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  task.status = 'completed'
  task.evictedTools = [{ toolCallId: 'old-tool', status: 'completed' }]
  const sr = { dshSessionId: 'sess-bg-tombstone', store }
  mgr.applyBackgroundUpdate(sr, th, { sessionUpdate: 'tool_call', toolCallId: 'old-tool', title: 'Late', status: 'pending' })
  mgr.applyBackgroundUpdate(sr, th, { sessionUpdate: 'tool_call_update', toolCallId: 'old-tool', status: 'completed' })
  const bgTools = th.background && Array.isArray(th.background.tools) ? th.background.tools : []
  assert.equal(bgTools.some((t) => t && t.toolCallId === 'old-tool'), false, 'tombstoned tool must not resurrect on background')
  await mgr.stop()
})

test('S3 round 4: normalizeStore strips legacy Chinese omission copy and back-fills marker counts', () => {
  const store = threads.createEmptyStore('sess-s3-legacy-copy')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const t1 = threads.createTask(th, { prompt: 'p', title: 'p' })
  t1.status = 'completed'
  t1.tools = [
    {
      toolCallId: 'old-stripped', title: 'Read', kind: 'fetch', status: 'completed',
      rawInputText: '', rawInputTruncated: false, content: undefined,
      contentText: 'preview line\n…（较旧工具详情已省略）', truncated: true, omittedDetail: true,
    },
    {
      toolCallId: 'omitted', title: '…（已省略 12 个较早工具）', kind: 'omitted', status: 'completed',
      truncated: true, omitted: true, omittedDetail: true, rawInputText: '', contentText: '', content: [],
    },
  ]
  const t2 = threads.createTask(th, { prompt: 'p2', title: 'p2' })
  t2.status = 'completed'
  t2.tools = [{
    toolCallId: 'omitted', title: '', kind: 'omitted', status: 'completed',
    truncated: true, omitted: true, omittedCount: 3, omittedDetail: true, rawInputText: '', contentText: '', content: [],
  }]
  const raw = JSON.stringify(store)
  assert.ok(raw.includes('较旧工具详情已省略') && raw.includes('已省略 12 个较早工具'), 'fixture must carry legacy copy')
  threads.normalizeStore(store)
  const stripped = t1.tools.find((t) => t.toolCallId === 'old-stripped')
  assert.equal(stripped.contentText, 'preview line')
  assert.equal(stripped.omittedDetail, true)
  const marker1 = t1.tools.find((t) => t.kind === 'omitted')
  assert.equal(marker1.omittedCount, 12)
  assert.equal(marker1.title, '')
  const marker2 = t2.tools.find((t) => t.kind === 'omitted')
  assert.equal(marker2.omittedCount, 3)
  const after = JSON.stringify({ store })
  assert.ok(!after.includes('较旧工具详情已省略') && !after.includes('已省略 12 个较早工具'), 'normalized store must not keep legacy Chinese copy')
  const again = JSON.stringify({ store })
  threads.normalizeStore(store)
  assert.equal(JSON.stringify({ store }), again, 'normalization must be idempotent')
})

test('S3 round 5: normalizeStore applies the same legacy migration to thread.background.tools', () => {
  const store = threads.createEmptyStore('sess-s3-bg-legacy')
  const th = threads.createThread(store, { title: 't', cwd: work })
  th.background = {
    resultText: '', thinkingText: '', plan: null, usage: null, messageIds: [], updatedAt: null,
    evictedTools: [
      { toolCallId: 'bg-live', status: 'in_progress' },
      { toolCallId: 'bg-done', status: 'completed' },
    ],
    tools: [
      {
        toolCallId: 'bg-huge', title: 'Read', kind: 'fetch', status: 'completed',
        content: [{ type: 'mystery', huge: 'x'.repeat(threads.MAX_TOOL_CONTENT_JSON + 2000) }],
        contentText: 'old preview\n…（较旧工具详情已省略）', truncated: true, omittedDetail: true,
      },
      {
        toolCallId: 'omitted', title: '…（已省略 9 个较早工具）', kind: 'omitted', status: 'completed',
        truncated: true, omitted: true, omittedDetail: true, rawInputText: '', contentText: '', content: [],
      },
    ],
  }
  threads.normalizeStore(store)
  const bg = th.background.tools
  const huge = bg.find((t) => t.toolCallId === 'bg-huge')
  assert.ok(JSON.stringify(huge.content).length <= threads.MAX_TOOL_CONTENT_JSON)
  assert.ok(!String(huge.contentText || '').includes('较旧工具详情已省略'))
  const marker = bg.find((t) => t.kind === 'omitted')
  assert.equal(marker.title, '')
  assert.equal(marker.omittedCount, 9)
  assert.deepEqual(th.background.evictedTools.map((e) => e.toolCallId), ['bg-done'])
  const snapshot = JSON.stringify(store)
  threads.normalizeStore(store)
  assert.equal(JSON.stringify(store), snapshot, 'background migration must be idempotent')
})

test('S3 round 5: normal tool text ending with the legacy phrase is preserved verbatim', () => {
  const store = threads.createEmptyStore('sess-s3-normal-phrase')
  const th = threads.createThread(store, { title: 't', cwd: work })
  const task = threads.createTask(th, { prompt: 'p', title: 'p' })
  task.status = 'completed'
  const normal = {
    toolCallId: 'normal', title: 'Bash', kind: 'execute', status: 'completed',
    rawInputText: 'echo "…（较旧工具详情已省略）"',
    content: [{ type: 'content', content: { type: 'text', text: '合法输出' } }],
    contentText: '合法输出\n…（较旧工具详情已省略）',
    truncated: false, omittedDetail: false,
  }
  task.tools = [normal]
  const before = JSON.parse(JSON.stringify(task.tools))
  threads.normalizeStore(store)
  assert.deepEqual(task.tools[0].contentText, before[0].contentText)
  assert.equal(task.tools[0].omittedDetail, false)
})
