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
