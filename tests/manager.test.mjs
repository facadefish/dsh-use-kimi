/**
 * tests/manager.test.mjs — end-to-end behavior of lib/manager.js against the fake ACP server
 * (tests/fake-kimi.mjs). Covers: cwd validation, handoff prompt composition, config read-back
 * (manual mode fail-closed), approval park/approve/reject, malformed permission, retry,
 * cancel (running / waiting for permission), restart recovery, resume fallback, idle close.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-use-kimi-test-'))
const work = path.join(root, 'work')
fs.mkdirSync(work, { recursive: true })
process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-home')
process.env.KIMI_CODE_HOME = path.join(root, 'kimi-home')
const fakeBin = path.join(here, 'fake-kimi.cmd')

const { KimiManager } = await import('../lib/manager.js')
const { DEFAULT_SETTINGS } = await import('../lib/settings.js')
const threadsMod = await import('../lib/threads.js')

function newManager(overrides = {}) {
  const settings = {
    ...DEFAULT_SETTINGS,
    kimiBin: fakeBin,
    idleMinutes: 0,
    usagePollSeconds: 0,
    defaultCwd: work,
    ...overrides,
  }
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  return mgr
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, timeoutMs = 15_000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > deadline) throw new Error('waitFor timeout')
    await sleep(stepMs)
  }
}
function findTask(mgr, dshSessionId, taskId) {
  const sr = mgr.getSession(dshSessionId)
  const found = threadsMod.findTaskAnywhere(sr.store, taskId)
  return found ? { thread: found.thread, task: found.task } : null
}

test('cwd validation and thread creation', () => {
  const mgr = newManager()
  assert.throws(() => mgr.createThread('sess-1', { cwd: path.join(root, 'missing') }), /工作目录不存在/)
  const thread = mgr.createThread('sess-1', { cwd: work })
  assert.equal(thread.cwd, path.resolve(work))
  assert.equal(thread.config.mode, 'default')
  assert.equal(mgr.state('sess-1').activeThreadId, thread.id)
})

test('agent handoff runs with manual mode read-back and composes the prompt', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-1', {
    prompt: '请评审方案正文',
    title: '评审A',
    context: '背景材料X',
    source: 'agent',
  })
  const result = await mgr.waitForTask('sess-1', task.id, 20_000)
  assert.equal(result.timedOut, false)
  assert.equal(result.task.status, 'completed', result.task.error || '')
  assert.match(result.task.resultText, /完成/)
  assert.match(result.task.prompt, /## 任务/)
  assert.match(result.task.prompt, /评审A/)
  assert.match(result.task.prompt, /背景材料X/)
  assert.equal(result.task.tools.length, 1)
  assert.equal(result.task.tools[0].status, 'completed')
  const thread = findTask(mgr, 'sess-1', task.id).thread
  assert.match(thread.acpSessionId, /^fake-/)
  const modeOpt = thread.configOptions.find((o) => o.id === 'mode')
  assert.equal(modeOpt.currentValue, 'default')
  assert.equal(thread.modes.currentModeId, 'default')
  assert.equal(result.task.usage.used, 1200)
  await mgr.stop()
})

test('permission is parked on the task, then approved/rejected from the panel', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-1', { prompt: '请执行 NEED_PERM 命令', source: 'panel' })
  const pending = await waitFor(() => {
    const sm = mgr.state('sess-1')
    return sm.pendingPermissions.find((p) => p.taskId === task.id)
  })
  assert.match(pending.title, /rm -rf build/)
  assert.deepEqual(
    pending.options.map((o) => o.kind),
    ['allow_once', 'allow_always', 'reject_once'],
  )
  assert.equal(findTask(mgr, 'sess-1', task.id).task.status, 'waiting_permission')
  assert.equal(mgr.state('sess-1').threads[0].status, 'waiting_permission')
  // The panel still sees full approval details, but the model-facing view must not.
  const panelView = mgr.getTaskView('sess-1', task.id)
  assert.ok(panelView.permission && panelView.permission.id === pending.id)
  const modelView = mgr.getTaskView('sess-1', task.id, { modelFacing: true })
  assert.equal(modelView.permission, null)
  assert.equal(modelView.awaitingApproval, true)
  assert.ok(!JSON.stringify(modelView).includes('allow_once'))
  assert.ok(!JSON.stringify(modelView).includes(pending.id))
  const modelList = mgr.listTaskViews('sess-1', { modelFacing: true })
  assert.ok(modelList.tasks.every((t) => t.permission === null))
  // Invalid option must be rejected without releasing the ACP promise.
  assert.throws(() => mgr.resolvePermission('sess-1', pending.id, { optionId: 'nope' }), /无效的审批选项/)
  const resolved = mgr.resolvePermission('sess-1', pending.id, { optionId: 'allow_once' })
  assert.equal(resolved.task.status, 'running')
  const done = await mgr.waitForTask('sess-1', task.id, 20_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')
  assert.match(done.task.resultText, /permission=allow_once/)

  // Second time: reject
  const { task: task2 } = mgr.submitTask('sess-1', { prompt: '请执行 NEED_PERM 命令 again', source: 'panel' })
  const pending2 = await waitFor(() => mgr.state('sess-1').pendingPermissions.find((p) => p.taskId === task2.id))
  mgr.resolvePermission('sess-1', pending2.id, { optionId: 'reject_once' })
  const done2 = await mgr.waitForTask('sess-1', task2.id, 20_000)
  assert.equal(done2.task.status, 'completed', done2.task.error || '')
  assert.match(done2.task.resultText, /permission=reject_once/)
  await mgr.stop()
})

test('malformed permission request fails the task quickly instead of hanging', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-1', { prompt: '请 MALFORMED_PERM', source: 'panel' })
  const result = await mgr.waitForTask('sess-1', task.id, 15_000)
  assert.equal(result.timedOut, false)
  assert.equal(result.task.status, 'failed')
  assert.match(result.task.error, /审批请求/)
  await mgr.stop()
})

test('failed task can be retried; attempts keep history', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-1', { prompt: '请 __FLAKE__ 处理', source: 'panel' })
  const first = await mgr.waitForTask('sess-1', task.id, 20_000)
  assert.equal(first.task.status, 'failed')
  assert.match(first.task.error, /fake transient failure/)
  assert.equal(first.task.attempts.length, 1)
  const retried = mgr.retryTask('sess-1', task.id)
  assert.equal(retried.task.status, 'queued')
  const second = await mgr.waitForTask('sess-1', task.id, 20_000)
  assert.equal(second.task.status, 'completed', second.task.error || '')
  assert.equal(second.task.attempts.length, 2)
  assert.equal(second.task.attempts[0].status, 'failed')
  assert.equal(second.task.attempts[1].status, 'completed')
  await mgr.stop()
})

test('cancel running task and timeout semantics', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-1', { prompt: '请 __SLOW__ 执行', source: 'panel' })
  await waitFor(() => findTask(mgr, 'sess-1', task.id)?.task.status === 'running')
  const short = await mgr.waitForTask('sess-1', task.id, 150)
  assert.equal(short.timedOut, true, 'timeout must not be treated as a result')
  assert.equal(short.task.status, 'running')
  await sleep(250) // let the fake enter its slow wait
  mgr.cancelTask('sess-1', task.id)
  const done = await mgr.waitForTask('sess-1', task.id, 10_000)
  assert.equal(done.timedOut, false)
  assert.equal(done.task.status, 'cancelled')
  await mgr.stop()
})

test('cancelling a task waiting for permission answers ACP cancelled', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-1', { prompt: '请 NEED_PERM 然后取消', source: 'panel' })
  await waitFor(() => mgr.state('sess-1').pendingPermissions.find((p) => p.taskId === task.id))
  mgr.cancelTask('sess-1', task.id)
  const done = await mgr.waitForTask('sess-1', task.id, 10_000)
  assert.equal(done.task.status, 'cancelled')
  assert.equal(done.task.permission, null)
  assert.equal(mgr.state('sess-1').pendingPermissions.length, 0)
  await mgr.stop()
})

test('invalid overrides are rejected and unknown model fails closed before prompt', async () => {
  const mgr = newManager()
  assert.throws(() => mgr.submitTask('sess-1', { prompt: 'hi', mode: 'turbo' }), /不支持的模式/)
  assert.throws(() => mgr.submitTask('sess-1', { prompt: 'hi', thinking: 'extreme' }), /不支持的推理档/)
  // Model-originated tasks may not switch permission mode; only the panel/user may.
  assert.throws(() => mgr.submitTask('sess-1', { prompt: 'hi', mode: 'auto' }), /侧栏/)
  assert.throws(() => mgr.submitTask('sess-1', { prompt: 'hi', source: 'agent', mode: 'yolo' }), /侧栏/)
  await assert.rejects(() => mgr.updateThreadConfig('sess-1', { mode: 'turbo' }), /不支持的模式/)
  const { task } = mgr.submitTask('sess-1', { prompt: '用未知模型', model: 'no-such-model', source: 'panel' })
  const result = await mgr.waitForTask('sess-1', task.id, 15_000)
  assert.equal(result.task.status, 'failed')
  assert.match(result.task.error, /Kimi 不支持 model="no-such-model"/)
  assert.equal(result.task.resultText, '')
  await mgr.stop()
})

test('FAKE_MODE_LIE: mode read-back mismatch fails closed before prompt', async () => {
  process.env.FAKE_MODE_LIE = '1'
  const mgr = newManager()
  try {
    const { task } = mgr.submitTask('sess-mode-lie', { prompt: '不应被执行', source: 'panel', cwd: work })
    const result = await mgr.waitForTask('sess-mode-lie', task.id, 15_000)
    assert.equal(result.task.status, 'failed')
    assert.match(result.task.error, /模式切换未生效/)
    assert.equal(result.task.resultText, '')
  } finally {
    delete process.env.FAKE_MODE_LIE
    await mgr.stop()
  }
})

test('FAKE_NO_MODE_OPTION: missing manual approval mode fails closed', async () => {
  process.env.FAKE_NO_MODE_OPTION = '1'
  const mgr = newManager()
  try {
    const { task } = mgr.submitTask('sess-no-mode', { prompt: '不应被执行', source: 'panel', cwd: work })
    const result = await mgr.waitForTask('sess-no-mode', task.id, 15_000)
    assert.equal(result.task.status, 'failed')
    assert.match(result.task.error, /手动审批模式/)
    assert.equal(result.task.resultText, '')
  } finally {
    delete process.env.FAKE_NO_MODE_OPTION
    await mgr.stop()
  }
})

test('restart recovery: running tasks become interrupted, history survives, resume works', async () => {
  const dsh = 'sess-restart'
  const mgr = newManager()
  const { task } = mgr.submitTask(dsh, { prompt: '第一条消息', title: '第一任务', source: 'panel' })
  const first = await mgr.waitForTask(dsh, task.id, 20_000)
  assert.equal(first.task.status, 'completed')
  const oldSessionId = findTask(mgr, dsh, task.id).thread.acpSessionId
  await mgr.stop()

  // Simulate a task that was running when the host died.
  const file = threadsMod.storePath(dsh)
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.threads[0].tasks.push({
    id: 'task_running_when_dead',
    seq: 99,
    kind: 'followup',
    title: '死掉的任务',
    prompt: 'x',
    status: 'running',
    resultText: '',
    tools: [],
    attempts: [{ attempt: 1, status: 'running', createdAt: new Date().toISOString() }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
  fs.writeFileSync(file, JSON.stringify(raw))

  const mgr2 = newManager()
  const sm = mgr2.state(dsh)
  const revived = sm.thread.tasks.find((t) => t.id === 'task_running_when_dead')
  assert.equal(revived.status, 'interrupted')
  assert.match(revived.error, /宿主重启/)
  const prior = sm.thread.tasks.find((t) => t.id === task.id)
  assert.equal(prior.resultText.includes('完成'), true)
  // Follow-up resumes the stored ACP session
  const { task: t2 } = mgr2.submitTask(dsh, { prompt: '第二条消息', source: 'panel' })
  const second = await mgr2.waitForTask(dsh, t2.id, 20_000)
  assert.equal(second.task.status, 'completed', second.task.error || '')
  const thread2 = findTask(mgr2, dsh, t2.id).thread
  assert.equal(thread2.acpSessionId, oldSessionId)
  await mgr2.stop()
})

test('resume failure falls back to a fresh Kimi session with a visible notice', async () => {
  const dsh = 'sess-resume-fail'
  const mgr = newManager()
  const { task } = mgr.submitTask(dsh, { prompt: '会被恢复的会话', source: 'panel' })
  await mgr.waitForTask(dsh, task.id, 20_000)
  const oldSessionId = findTask(mgr, dsh, task.id).thread.acpSessionId
  await mgr.stop()

  const events = []
  const mgr2 = newManager()
  mgr2.addSubscriber({
    write: (chunk) => events.push(...String(chunk).split('\n\n').filter((s) => s.startsWith('data: ')).map((s) => JSON.parse(s.slice(6)))),
    end: () => {},
    on: () => {},
    writableEnded: false,
  }, dsh)
  process.env.FAKE_NO_RESUME = '1'
  try {
    const { task: t2 } = mgr2.submitTask(dsh, { prompt: '恢复失败后的新任务', source: 'panel' })
    const second = await mgr2.waitForTask(dsh, t2.id, 20_000)
    assert.equal(second.task.status, 'completed', second.task.error || '')
    const thread2 = findTask(mgr2, dsh, t2.id).thread
    assert.notEqual(thread2.acpSessionId, oldSessionId)
    assert.ok(events.some((e) => e.type === 'notice' && /无法恢复原 Kimi 会话/.test(e.text)))
  } finally {
    delete process.env.FAKE_NO_RESUME
    await mgr2.stop()
  }
})

test('idle timer closes the ACP child after the configured minutes', async () => {
  const mgr = newManager({ idleMinutes: 0.01 }) // ~0.6s, for the test only
  const { task } = mgr.submitTask('sess-idle', { prompt: '短暂任务', source: 'panel' })
  const done = await mgr.waitForTask('sess-idle', task.id, 20_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')
  const sr = mgr.getSession('sess-idle')
  const rt = [...sr.runtimes.values()][0]
  assert.ok(rt.client, 'client should stay alive right after the task')
  await waitFor(() => rt.client === null, 5000)
  await mgr.stop()
})

test('usagePollSeconds=0 keeps polling disabled', () => {
  const mgr = newManager({ usagePollSeconds: 0 })
  mgr.start()
  assert.equal(mgr.usage.pollSeconds, 0)
  assert.equal(mgr.usage.timer, null)
  assert.equal(mgr.usage.snapshot.fetchedAt, null)
  return mgr.stop()
})

test('background output, replayed history and late duplicate updates never enter a task', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-bg', { prompt: '请评审方案正文', source: 'panel' })
  const done = await mgr.waitForTask('sess-bg', task.id, 20_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')
  const sr = mgr.getSession('sess-bg')
  const found = threadsMod.findTaskAnywhere(sr.store, task.id)
  const thread = found.thread
  const sid = thread.acpSessionId
  found.task.messageIds = ['msg-old']

  // Late chunk of the finished task is dropped (neither in task nor in background).
  mgr.onSessionUpdate('sess-bg', {
    sessionId: sid,
    update: { sessionUpdate: 'agent_message_chunk', messageId: 'msg-old', content: { type: 'text', text: 'LATE-OLD' } },
  })
  assert.ok(!JSON.stringify(mgr.state('sess-bg').thread).includes('LATE-OLD'))

  // Chunks replayed while resume/load is running are ignored.
  const rt = [...sr.runtimes.values()][0]
  rt.replayingSessionId = sid
  mgr.onSessionUpdate('sess-bg', {
    sessionId: sid,
    update: { sessionUpdate: 'agent_message_chunk', messageId: 'msg-replay', content: { type: 'text', text: 'REPLAYED' } },
  })
  rt.replayingSessionId = null
  assert.ok(!JSON.stringify(mgr.state('sess-bg').thread).includes('REPLAYED'))

  // New output while no task is active is kept as thread background.
  mgr.onSessionUpdate('sess-bg', {
    sessionId: sid,
    update: { sessionUpdate: 'agent_message_chunk', messageId: 'msg-bg', content: { type: 'text', text: '后台一句' } },
  })
  const st = mgr.state('sess-bg')
  assert.match(st.thread.background.resultText, /后台一句/)
  assert.equal(st.thread.background.resultText.includes('LATE-OLD'), false)

  // The next task starts clean: background is not its result.
  const { task: next } = mgr.submitTask('sess-bg', { prompt: '第二个任务', source: 'panel' })
  const nextDone = await mgr.waitForTask('sess-bg', next.id, 20_000)
  assert.equal(nextDone.task.status, 'completed', nextDone.task.error || '')
  assert.ok(!nextDone.task.resultText.includes('后台一句'))
  await mgr.stop()
})

test('background message continuing after the next task starts stays in background', async () => {
  const mgr = newManager()
  const { task } = mgr.submitTask('sess-bg-cont', { prompt: '建立会话', source: 'panel' })
  const done = await mgr.waitForTask('sess-bg-cont', task.id, 20_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')
  const sr = mgr.getSession('sess-bg-cont')
  const found = threadsMod.findTaskAnywhere(sr.store, task.id)
  const thread = found.thread
  const sid = thread.acpSessionId
  // First half of a background message arrives between tasks...
  mgr.onSessionUpdate('sess-bg-cont', {
    sessionId: sid,
    update: { sessionUpdate: 'agent_message_chunk', messageId: 'bg-same', content: { type: 'text', text: '后台前半' } },
  })
  // ...the next task starts while the background turn is still streaming...
  const { task: slow } = mgr.submitTask('sess-bg-cont', { prompt: '__SLOW__ 新任务', source: 'panel' })
  await waitFor(() => findTask(mgr, 'sess-bg-cont', slow.id)?.task.status === 'running')
  // ...and the second half (same messageId) must stay in background, not enter the task.
  mgr.onSessionUpdate('sess-bg-cont', {
    sessionId: sid,
    update: { sessionUpdate: 'agent_message_chunk', messageId: 'bg-same', content: { type: 'text', text: '后台后半' } },
  })
  const taskNow = findTask(mgr, 'sess-bg-cont', slow.id).task
  assert.ok(!taskNow.resultText.includes('后台后半'), 'background continuation leaked into the task')
  const st = mgr.state('sess-bg-cont')
  assert.match(st.thread.background.resultText, /后台前半后台后半/)
  mgr.cancelTask('sess-bg-cont', slow.id)
  await mgr.waitForTask('sess-bg-cont', slow.id, 10_000)
  await mgr.stop()
})

test('stop() cancels an active turn and closes the ACP session before killing the child', async () => {
  const logPath = path.join(root, 'stop-methods.log')
  process.env.FAKE_LOG = logPath
  try {
    const mgr = newManager()
    const { task } = mgr.submitTask('sess-stop', { prompt: '__SLOW__ 等待停止', source: 'panel' })
    await waitFor(() => findTask(mgr, 'sess-stop', task.id)?.task.status === 'running')
    // Wait until the prompt actually reached the fake ACP child (status 'running' alone is set
    // before session/new handshake finishes).
    await waitFor(() => {
      try { return fs.readFileSync(logPath, 'utf8').includes('session/prompt') } catch { return false }
    })
    await mgr.stop()
    const log = fs.readFileSync(logPath, 'utf8')
    assert.match(log, /session\/cancel/)
    assert.match(log, /session\/close/)
  } finally {
    delete process.env.FAKE_LOG
  }
})

test('threads: select / rename / delete and active-task guard', async () => {
  const mgr = newManager()
  const a = mgr.createThread('sess-threads', { cwd: work, title: 'A' })
  const b = mgr.createThread('sess-threads', { cwd: work, title: 'B' })
  assert.equal(mgr.state('sess-threads').activeThreadId, b.id)
  mgr.selectThread('sess-threads', a.id)
  assert.equal(mgr.state('sess-threads').activeThreadId, a.id)
  mgr.renameThread('sess-threads', b.id, 'B2')
  assert.equal(mgr.state('sess-threads').threads.find((t) => t.id === b.id).title, 'B2')
  const { task } = mgr.submitTask('sess-threads', { prompt: '请 __SLOW__', source: 'panel' })
  await waitFor(() => findTask(mgr, 'sess-threads', task.id)?.task.status === 'running')
  await assert.rejects(() => mgr.deleteThread('sess-threads', a.id), /仍有任务/)
  mgr.cancelTask('sess-threads', task.id)
  await mgr.waitForTask('sess-threads', task.id, 10_000)
  await mgr.deleteThread('sess-threads', b.id)
  assert.equal(mgr.state('sess-threads').threads.length, 1)
  await mgr.stop()
})

test('SSE subscribers are isolated per DSH session', async () => {
  const mgr = newManager()
  const listen = (sessionId) => {
    const events = []
    let closed = false
    const res = {
      writableEnded: false,
      write(chunk) {
        for (const part of String(chunk).split('\n\n')) {
          if (part.startsWith('data: ')) events.push(JSON.parse(part.slice(6)))
        }
      },
      end() { closed = true },
      on() {},
    }
    const { unsubscribe, token } = mgr.addSubscriber(res, sessionId)
    return { events, unsubscribe, token, isClosed: () => closed }
  }
  assert.throws(() => mgr.addSubscriber({ write() {}, on() {}, end() {} }), /sessionId/)
  const a = listen('sess-a')
  const b = listen('sess-b')
  mgr.broadcast({ type: 'task', dshSessionId: 'sess-a', task: { id: 't1', status: 'running' } })
  mgr.broadcast({ type: 'usage', usage: { available: true } })
  assert.deepEqual(a.events.map((e) => e.type), ['task', 'usage'])
  assert.deepEqual(b.events.map((e) => e.type), ['usage'])
  assert.ok(typeof a.token === 'string' && a.token.length >= 24)
  assert.equal(mgr.hasPanelToken('sess-a', a.token), true)
  assert.equal(mgr.hasPanelToken('sess-b', a.token), false)
  assert.equal(mgr.hasPanelToken('sess-a', 'wrong'), false)
  a.unsubscribe()
  b.unsubscribe()
  assert.equal(mgr.hasPanelToken('sess-a', a.token), false)
  mgr.broadcast({ type: 'task', dshSessionId: 'sess-a', task: { id: 't2', status: 'running' } })
  assert.equal(a.events.length, 2)
  await mgr.stop()
})

test('initialize failure stops the spawned ACP child (no orphan process)', async () => {
  const { AcpClient } = await import('../lib/acp.js')
  process.env.FAKE_NO_INIT = '1'
  const client = new AcpClient({ bin: fakeBin, cwd: work, initTimeoutMs: 200 })
  try {
    await assert.rejects(() => client.start(), /超时/)
    assert.equal(client.exited, true)
    const pid = client.pid
    await sleep(200)
    if (pid) {
      let alive = true
      try { process.kill(pid, 0) } catch { alive = false }
      assert.equal(alive, false, 'kimi acp child should have been stopped after initialize failure')
    }
  } finally {
    delete process.env.FAKE_NO_INIT
  }
})

// ---------------------------------------------------------------------------------------------
// v0.4.1: follow-up tool, revision/attempt metadata, config actual-vs-desired + rollback,
// rich tool trace merging/truncation.
// ---------------------------------------------------------------------------------------------

test('followupTask appends to the same thread and reports busy/queued info behind active work', async (t) => {
  const mgr = newManager()
  t.after(async () => { await mgr.stop() })
  const first = mgr.submitTask('sess-follow', { prompt: '请 __SLOW__ 执行', title: '慢任务', source: 'panel' })
  await waitFor(() => findTask(mgr, 'sess-follow', first.task.id)?.task.status === 'running')
  const follow = mgr.followupTask('sess-follow', { taskId: first.task.id, prompt: '再检查一下', title: '补充' })
  assert.equal(follow.busy, true)
  assert.equal(follow.status, 'queued')
  assert.equal(follow.task.status, 'queued')
  assert.equal(follow.blockedByTaskId, first.task.id)
  assert.equal(follow.queuePosition, 1)
  assert.equal(follow.thread.id, first.thread.id)
  assert.equal(follow.thread.tasks.length, 2)
  assert.equal(follow.task.kind, 'followup')
  // panel prompts are sent verbatim; only agent handoffs get the composed prompt wrapper
  assert.equal(follow.task.prompt, '再检查一下')
  assert.equal(first.thread.tasks[0].kind, 'handoff')
  assert.equal(first.thread.tasks[0].prompt, '请 __SLOW__ 执行')
  // a second queued follow-up reports position 2
  const follow2 = mgr.followupTask('sess-follow', { taskId: first.task.id, prompt: '第三方补充' })
  assert.equal(follow2.busy, true)
  assert.equal(follow2.queuePosition, 2)
  assert.equal(follow2.status, 'queued')
  // cross-session isolation: another DSH session cannot resolve this task
  assert.throws(() => mgr.followupTask('sess-other', { taskId: first.task.id, prompt: '越权' }), /不属于当前 DSH 会话/)
  // thread config stays the same (follow-up cannot override model/thinking/mode)
  assert.equal(follow.thread.config.mode, 'default')

  mgr.cancelTask('sess-follow', first.task.id)
  const done = await mgr.waitForTask('sess-follow', follow.task.id, 15_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')
  const after = findTask(mgr, 'sess-follow', follow.task.id)
  assert.match(after.thread.acpSessionId, /^fake-/)
})

test('resendTask records rootTaskId and monotonically increasing revision', async (t) => {
  const mgr = newManager()
  t.after(async () => { await mgr.stop() })
  const { task } = mgr.submitTask('sess-rev', { prompt: '第一版', title: '稿子', source: 'panel' })
  await mgr.waitForTask('sess-rev', task.id, 15_000)
  const view1 = mgr.getTaskView('sess-rev', task.id)
  assert.equal(view1.rootTaskId, task.id)
  assert.equal(view1.revision, 1)
  const r1 = mgr.resendTask('sess-rev', task.id, { prompt: '第二版' })
  assert.equal(r1.task.rootTaskId, task.id)
  assert.equal(r1.task.revision, 2)
  assert.equal(r1.task.resendOf, task.id)
  await mgr.waitForTask('sess-rev', r1.task.id, 15_000)
  const r2 = mgr.resendTask('sess-rev', r1.task.id, { prompt: '第三版' })
  assert.equal(r2.task.rootTaskId, task.id)
  assert.equal(r2.task.revision, 3)
  assert.equal(r2.task.resendOf, r1.task.id)
  await mgr.waitForTask('sess-rev', r2.task.id, 15_000)
  const v2 = mgr.getTaskView('sess-rev', r2.task.id)
  assert.equal(v2.revision, 3)
  assert.equal(v2.rootTaskId, task.id)
  // separate root chain starts from 1
  const other = mgr.submitTask('sess-rev', { prompt: '另一件事', source: 'panel' })
  await mgr.waitForTask('sess-rev', other.task.id, 15_000)
  const ro = mgr.resendTask('sess-rev', other.task.id, { prompt: '另一件事 v2' })
  assert.equal(ro.task.rootTaskId, other.task.id)
  assert.equal(ro.task.revision, 2)
  await mgr.waitForTask('sess-rev', ro.task.id, 15_000)
})

test('updateThreadConfig applies live with read-back, rejects unknown model, and rolls back partial failures', async (t) => {
  const mgr = newManager()
  t.after(async () => { await mgr.stop() })
  const { task } = mgr.submitTask('sess-cfg', { prompt: '配置测试', source: 'panel' })
  await mgr.waitForTask('sess-cfg', task.id, 15_000)
  const sr = mgr.getSession('sess-cfg')
  const thread = threadsMod.activeThread(sr.store)
  // live apply while idle
  const updated = await mgr.updateThreadConfig('sess-cfg', { model: 'k3.1-pro', thinking: 'max', mode: 'plan' })
  assert.equal(updated.config.model, 'k3.1-pro')
  assert.equal(updated.config.thinking, 'max')
  assert.equal(updated.config.mode, 'plan')
  assert.deepEqual(mgr.effectiveConfig(thread), { model: 'k3.1-pro', thinking: 'max', mode: 'plan' })

  // unknown model rejected BEFORE touching the ACP session
  await assert.rejects(() => mgr.updateThreadConfig('sess-cfg', { model: 'no-such' }), (err) => {
    assert.match(err.message, /Kimi 不支持 model="no-such"/)
    assert.equal(err.details.kind, 'config')
    assert.equal(err.details.expected.model, 'no-such')
    assert.equal(err.details.actual.model, 'k3.1-pro')
    assert.equal(err.details.rollback.attempted, false)
    return true
  })
  assert.deepEqual(mgr.effectiveConfig(thread), { model: 'k3.1-pro', thinking: 'max', mode: 'plan' })

  // desired config keeps the last successful values
  assert.equal(thread.config.model, 'k3.1-pro')
  assert.equal(thread.config.thinking, 'max')
  assert.equal(thread.config.mode, 'plan')
  assert.deepEqual(mgr.effectiveConfig(thread), { model: 'k3.1-pro', thinking: 'max', mode: 'plan' })
  // after rollback the thread still runs normally
  const second = mgr.submitTask('sess-cfg', { prompt: '回滚后再跑', source: 'panel' })
  const done = await mgr.waitForTask('sess-cfg', second.task.id, 15_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')

  // partial failure: mode+model switch succeed, thinking switch is lied about by the ACP server
  // → BOTH the model and the mode are rolled back to the actual values from before the attempt.
  // FAKE_THINKING_LIE must be set before the ACP child is spawned, so this uses a fresh manager.
  process.env.FAKE_THINKING_LIE = '1'
  let mgr2
  try {
    mgr2 = newManager()
    t.after(async () => { await mgr2.stop() })
    const first2 = mgr2.submitTask('sess-cfg-rb', { prompt: '回滚测试首任务', source: 'panel' })
    await mgr2.waitForTask('sess-cfg-rb', first2.task.id, 15_000)
    const sr2 = mgr2.getSession('sess-cfg-rb')
    const thread2 = threadsMod.activeThread(sr2.store)
    const beforeActual = mgr2.effectiveConfig(thread2)
    assert.deepEqual(beforeActual, { model: 'k3.2-flash', thinking: 'high', mode: 'default' })
    await assert.rejects(
      () => mgr2.updateThreadConfig('sess-cfg-rb', { model: 'k3.1-pro', thinking: 'max', mode: 'plan' }),
      (err) => {
        assert.match(err.message, /切换配置失败/)
        assert.match(err.message, /期望/)
        assert.match(err.message, /实际/)
        assert.match(err.message, /已恢复到切换前的实际值/)
        assert.equal(err.details.kind, 'config')
        assert.equal(err.details.expected.model, 'k3.1-pro')
        assert.equal(err.details.expected.thinking, 'max')
        assert.equal(err.details.actual.model, 'k3.2-flash')
        assert.equal(err.details.actual.thinking, 'high')
        assert.equal(err.details.actual.mode, 'default')
        assert.equal(err.details.rollback.attempted, true)
        assert.equal(err.details.rollback.ok, true)
        return true
      },
    )
    // desired config keeps the last successful values; actual is restored
    assert.equal(thread2.config.model, '')
    assert.equal(thread2.config.thinking, '')
    assert.equal(thread2.config.mode, 'default')
    assert.deepEqual(mgr2.effectiveConfig(thread2), beforeActual)
    // after rollback the thread still runs normally (desired config is unchanged, no thinking lie hit)
    const next2 = mgr2.submitTask('sess-cfg-rb', { prompt: '回滚后再跑', source: 'panel' })
    const done2 = await mgr2.waitForTask('sess-cfg-rb', next2.task.id, 15_000)
    assert.equal(done2.task.status, 'completed', done2.task.error || '')
    assert.equal(done2.task.prompt, '回滚后再跑')
  } finally {
    delete process.env.FAKE_THINKING_LIE
  }
})

test('updateThreadConfig while busy stores desired only and leaves actual ACP values untouched', async (t) => {
  const mgr = newManager()
  t.after(async () => { await mgr.stop() })
  const { task } = mgr.submitTask('sess-busy-cfg', { prompt: '请 __SLOW__ 执行', source: 'panel' })
  await waitFor(() => findTask(mgr, 'sess-busy-cfg', task.id)?.task.status === 'running')
  const sr = mgr.getSession('sess-busy-cfg')
  const thread = threadsMod.activeThread(sr.store)
  const before = mgr.effectiveConfig(thread)
  const res = await mgr.updateThreadConfig('sess-busy-cfg', { model: 'k3.1-pro', thinking: 'low' })
  assert.equal(res.config.model, 'k3.1-pro')
  assert.equal(res.config.thinking, 'low')
  // ACP actual values did not change while busy
  assert.deepEqual(mgr.effectiveConfig(thread), before)
  mgr.cancelTask('sess-busy-cfg', task.id)
  await mgr.waitForTask('sess-busy-cfg', task.id, 10_000)
  // the desired values apply on the next task
  const next = mgr.submitTask('sess-busy-cfg', { prompt: '下一次任务', source: 'panel', kind: 'followup' })
  const done = await mgr.waitForTask('sess-busy-cfg', next.task.id, 15_000)
  assert.equal(done.task.status, 'completed', done.task.error || '')
  assert.deepEqual(mgr.effectiveConfig(thread), { model: 'k3.1-pro', thinking: 'low', mode: 'default' })
})

test('threads: tool trace merges out-of-order updates, truncates oversized payloads, and enforces budget', () => {
  const store = threadsMod.createEmptyStore('sess-util')
  const th = threadsMod.createThread(store, { title: 't', cwd: work })
  const task = threadsMod.createTask(th, { prompt: 'p', title: 'p' })
  // update arriving before call still creates the entry
  threadsMod.applySessionUpdate(task, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c1',
    status: 'in_progress',
    content: [{ type: 'content', content: { type: 'text', text: 'partial' } }],
  })
  assert.equal(task.tools.length, 1)
  assert.equal(task.tools[0].contentText, 'partial')
  // status-only update merges into the known entry and keeps earlier details
  threadsMod.applySessionUpdate(task, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Shell', kind: 'execute' })
  assert.equal(task.tools[0].title, 'Shell')
  assert.equal(task.tools[0].contentText, 'partial')
  // large rawInput is clipped; rawInput object dropped to save disk
  const huge = 'x'.repeat(threadsMod.MAX_TOOL_RAW_INPUT + 500)
  threadsMod.applySessionUpdate(task, {
    sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'Big', kind: 'execute', status: 'in_progress', rawInput: { data: huge },
  })
  const c2 = task.tools.find((t) => t.toolCallId === 'c2')
  assert.equal(c2.rawInputTruncated, true)
  assert.equal(c2.rawInput, undefined)
  assert.ok(c2.rawInputText.length <= threadsMod.MAX_TOOL_RAW_INPUT + 20)
  // later status-only update keeps the clipped rawInputText
  threadsMod.applySessionUpdate(task, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'completed' })
  const c2b = task.tools.find((t) => t.toolCallId === 'c2')
  assert.equal(c2b.status, 'completed')
  assert.equal(c2b.rawInputText, c2.rawInputText)
  // content JSON larger than MAX_TOOL_CONTENT_JSON is shrunk structurally; text clipped
  const bigText = 'y'.repeat(threadsMod.MAX_TOOL_CONTENT_JSON + 5000)
  threadsMod.applySessionUpdate(task, {
    sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: bigText } }],
  })
  const c2c = task.tools.find((t) => t.toolCallId === 'c2')
  assert.ok(JSON.stringify(c2c.content).length <= threadsMod.MAX_TOOL_CONTENT_JSON + 2000)
  assert.ok(c2c.contentText.length <= threadsMod.MAX_TOOL_TEXT + 20)
  assert.equal(c2c.truncated, true)
  // budget: many large tools → oldest details are cleared, newest kept
  for (let i = 0; i < 40; i += 1) {
    threadsMod.applySessionUpdate(task, {
      sessionUpdate: 'tool_call', toolCallId: `b${i}`, title: `T${i}`, kind: 'execute', status: 'completed',
      rawInput: { data: 'z'.repeat(5000) },
      content: [{ type: 'content', content: { type: 'text', text: 'w'.repeat(6000) } }],
    })
  }
  const total = task.tools.reduce((n, t) => n + (t.rawInputText || '').length + (t.contentText || '').length, 0)
  assert.ok(total <= threadsMod.MAX_TASK_TOOL_CHARS + 8000, `tool trace total ${total} exceeds budget`)
  // Omission is structural (omittedDetail flag); user-visible copy comes from the panel locale.
  assert.ok(task.tools.slice(0, 10).some((t) => t.omittedDetail === true && !/较旧工具详情已省略/.test(t.contentText || '')))
  const newest = task.tools[task.tools.length - 1]
  assert.ok(newest.contentText.length > 5000, 'newest tool details must be kept')
})
