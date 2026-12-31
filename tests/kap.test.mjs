/**
 * tests/kap.test.mjs — opt-in KAP continuation (v0.5.0).
 *
 * The import path must be provable without touching a real ~/.kimi-code:
 *  - disabled by default, and nothing (not even discovery) runs while disabled;
 *  - an import always goes through session/load and never falls back to session/new;
 *  - a failed load rolls the thread back and creates nothing;
 *  - replay text is bounded and available through the read-only replay endpoint.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-use-kimi-kap-'))
const work = path.join(root, 'work')
fs.mkdirSync(work, { recursive: true })
process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-home')
process.env.KIMI_CODE_HOME = path.join(root, 'kimi-home')

const threads = await import('../lib/threads.js')
const { KimiManager } = await import('../lib/manager.js')
const { DEFAULT_SETTINGS } = await import('../lib/settings.js')
const kap = await import('../lib/kap.js')

const KAP_ID = 'session_kap_test_1'

function fakeKap(calls) {
  const info = { id: KAP_ID, title: 'KAP 旧评审', cwd: work, updatedAt: '2026-01-01T00:00:00.000Z' }
  return {
    inst: { product: 'kimi-code-cli', version: '2.11.1' },
    async listSessions() { calls.list.push(1); return [info] },
    async getSession(id) { calls.get.push(id); return info },
  }
}

function settings(extra = {}) {
  return {
    ...DEFAULT_SETTINGS,
    kimiBin: path.join(here, 'fake-kimi.cmd'),
    idleMinutes: 0,
    usagePollSeconds: 0,
    defaultCwd: work,
    ...extra,
  }
}

test('KAP is disabled by default and never touches the local Kimi instance', async () => {
  let factoryCalls = 0
  const mgr = new KimiManager({ settings: settings(), getSessionCwd: () => work, kapClientFactory: async () => { factoryCalls += 1; return fakeKap({ list: [], get: [] }) } })
  mgr.usage.stop()
  assert.deepEqual(await mgr.kapStatus(), { enabled: false, available: false, reason: 'disabled' })
  await assert.rejects(() => mgr.listKapSessions('sess-disabled'), /未启用/u)
  await assert.rejects(() => mgr.importKapThread('sess-disabled', { kapSessionId: KAP_ID }), /未启用/u)
  assert.equal(factoryCalls, 0)
  await mgr.stop()
})

test('KAP import loads the original session, records bounded replay, and is idempotent', async () => {
  const calls = { list: [], get: [] }
  const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap(calls) })
  mgr.usage.stop()
  const status = await mgr.kapStatus()
  assert.equal(status.enabled, true)
  assert.equal(status.available, true)
  const list = await mgr.listKapSessions('sess-kap')
  assert.equal(list.length, 1)
  const result = await mgr.importKapThread('sess-kap', { kapSessionId: KAP_ID })
  assert.equal(result.existing, false)
  assert.equal(result.thread.origin, 'kap')
  assert.equal(result.thread.kapSessionId, KAP_ID)
  assert.ok(result.replayCount >= 3, 'user + agent + tool replay items are kept')
  const detail = mgr.state('sess-kap', { threadId: result.thread.id })
  const thread = detail.thread
  assert.equal(thread.acpSessionId, KAP_ID, 'must load the given KAP session id, not create a new one')
  assert.equal(thread.replay, undefined, 'full replay is not shipped in every state payload')
  const replay = mgr.getThreadReplay('sess-kap', result.thread.id)
  assert.ok(replay.items.some((i) => i.role === 'user' && i.text.includes('旧问题')))
  assert.ok(replay.items.some((i) => i.role === 'agent' && i.text.includes('旧回答')))
  assert.ok(replay.items.some((i) => i.role === 'tool' && i.toolCallId === 'replay-tool-1'))
  const again = await mgr.importKapThread('sess-kap', { kapSessionId: KAP_ID })
  assert.equal(again.existing, true)
  assert.equal(again.thread.id, result.thread.id)
  await mgr.stop()
})

test('KAP account discovery honours KIMI_CODE_HOME', () => {
  const home = process.env.KIMI_CODE_HOME
  const dir = path.join(home, 'server', 'instances')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(home, 'server.token'), 'test-token\n')
  fs.writeFileSync(path.join(dir, 'one.json'), JSON.stringify({
    server_id: 'srv-test', port: 45678, host: '127.0.0.1', product: 'kimi-code-cli', host_version: '2.11.1', started_at: 1,
  }))
  const instances = kap.readInstances()
  assert.equal(instances.length, 1)
  assert.equal(instances[0].origin, 'http://127.0.0.1:45678')
  assert.equal(instances[0].token, 'test-token')
})

test('failed session/load rolls back and never creates a replacement session', async () => {
  process.env.FAKE_NO_RESUME = '1'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const before = mgr.state('sess-fail', {}).threads.length
    await assert.rejects(() => mgr.importKapThread('sess-fail', { kapSessionId: KAP_ID }), /session\/load 失败/u)
    const after = mgr.state('sess-fail', {}).threads.length
    assert.equal(after, before, 'failed import must not leave a thread behind')
    await mgr.stop()
  } finally {
    delete process.env.FAKE_NO_RESUME
  }
})


test('KAP import is invisible until session/load succeeds', async () => {
  process.env.FAKE_LOAD_DELAY_MS = '250'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const pending = mgr.importKapThread('sess-importing', { kapSessionId: 'session_kap_slow' })
    await new Promise((r) => setTimeout(r, 60))
    const during = mgr.state('sess-importing', {})
    assert.equal(during.threads.length, 0, 'importing thread must not appear in the active list')
    assert.equal(during.activeThreadId, null)
    const result = await pending
    const after = mgr.state('sess-importing', {})
    assert.equal(after.threads.length, 1)
    assert.equal(after.activeThreadId, result.thread.id)
    await mgr.stop()
  } finally { delete process.env.FAKE_LOAD_DELAY_MS }
})

test('KAP-imported thread never falls back to session/new when resume/load fails', async () => {
  const logFile = path.join(root, 'kap-methods.log')
  fs.writeFileSync(logFile, '')
  process.env.FAKE_LOG = logFile
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const result = await mgr.importKapThread('sess-no-new', { kapSessionId: 'session_kap_resume_fail' })
    const sr = mgr.getSession('sess-no-new')
    const thread = threads.findThread(sr.store, result.thread.id)
    const rt = mgr.getRuntime(sr, thread)
    mgr.stopRuntimeClient(rt, 'test')
    process.env.FAKE_NO_RESUME = '1'
    const task = mgr.submitTask('sess-no-new', { threadId: thread.id, prompt: '继续', source: 'panel' }).task
    await new Promise((r) => setTimeout(r, 800))
    assert.notEqual(task.status, 'completed', 'imported thread must not complete via a new session')
    assert.match(String(task.error || ''), /未新建替代会话/u)
    const methods = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean)
    assert.equal(methods.includes('session/new'), false, 'no session/new may be called for an imported thread')
    await mgr.stop()
  } finally {
    delete process.env.FAKE_LOG
    delete process.env.FAKE_NO_RESUME
  }
})

test('concurrent imports of the same KAP session share one load', async () => {
  process.env.FAKE_LOAD_DELAY_MS = '250'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const [a, b] = await Promise.all([
      mgr.importKapThread('sess-concurrent', { kapSessionId: 'session_kap_concurrent' }),
      mgr.importKapThread('sess-concurrent', { kapSessionId: 'session_kap_concurrent' }),
    ])
    assert.equal(a.thread.id, b.thread.id)
    const state = mgr.state('sess-concurrent', {})
    assert.equal(state.threads.filter((t) => t.kapSessionId === 'session_kap_concurrent').length, 1)
    await mgr.stop()
  } finally {
    delete process.env.FAKE_LOAD_DELAY_MS
  }
})

test('huge replay chunks stay bounded in the read-only replay payload', async () => {
  process.env.FAKE_LOAD_BIG_REPLAY = '1'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const result = await mgr.importKapThread('sess-big-replay', { kapSessionId: 'session_kap_big_replay' })
    const replay = mgr.getThreadReplay('sess-big-replay', result.thread.id)
    assert.ok(replay.items.length > 0)
    for (const item of replay.items) {
      assert.ok(String(item.text || '').length <= 60000, 'each replay item must be bounded')
      if (item.title) assert.ok(String(item.title).length <= 4000, 'tool titles must be bounded')
    }
    assert.ok(Buffer.byteLength(JSON.stringify(replay), 'utf8') <= 200000, 'replay payload must stay bounded')
    assert.equal(replay.truncated, true)
    await mgr.stop()
  } finally {
    delete process.env.FAKE_LOAD_BIG_REPLAY
  }
})

test('replay metadata cannot bypass the serialized payload cap', async () => {
  process.env.FAKE_LOAD_BIG_MESSAGE_ID = '1'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const result = await mgr.importKapThread('sess-big-id', { kapSessionId: 'session_kap_big_id' })
    const replay = mgr.getThreadReplay('sess-big-id', result.thread.id)
    assert.ok(Buffer.byteLength(JSON.stringify(replay), 'utf8') <= 200000, 'replay payload must stay under the serialized cap')
    for (const item of replay.items) {
      assert.ok(String(item.messageId || '').length <= 200, 'messageId must be bounded')
    }
    await mgr.stop()
  } finally {
    delete process.env.FAKE_LOAD_BIG_MESSAGE_ID
  }
})

test('a flood of long replay ids is trimmed and marked truncated', async () => {
  process.env.FAKE_LOAD_MESSAGE_ID_FLOOD = '1'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const result = await mgr.importKapThread('sess-id-flood', { kapSessionId: 'session_kap_id_flood' })
    const replay = mgr.getThreadReplay('sess-id-flood', result.thread.id)
    assert.ok(Buffer.byteLength(JSON.stringify(replay), 'utf8') <= 200000, 'replay payload must stay under the serialized cap')
    assert.ok(replay.items.length <= 400, 'replay item count must stay bounded')
    assert.equal(replay.truncated, true)
    for (const item of replay.items) assert.ok(String(item.messageId || '').length <= 200)
    await mgr.stop()
  } finally {
    delete process.env.FAKE_LOAD_MESSAGE_ID_FLOOD
  }
})

test('replay at the item boundary stays within the cap once metadata is included', async () => {
  process.env.FAKE_LOAD_BOUNDARY_REPLAY = '1'
  try {
    const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
    mgr.usage.stop()
    const result = await mgr.importKapThread('sess-boundary', { kapSessionId: 'session_kap_boundary' })
    const replay = mgr.getThreadReplay('sess-boundary', result.thread.id)
    const bytes = Buffer.byteLength(JSON.stringify(replay), 'utf8')
    assert.ok(bytes <= 200000, `full replay payload must stay <= 200000 bytes, got ${bytes}`)
    assert.ok(bytes > 190000, `test should exercise the boundary, got ${bytes}`)
    assert.equal(replay.truncated, true)
    assert.ok(replay.items.length <= 400)
    await mgr.stop()
  } finally {
    delete process.env.FAKE_LOAD_BOUNDARY_REPLAY
  }
})

test('legacy persisted replay over the full payload cap is re-trimmed at the read exit', async () => {
  const mgr = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
  mgr.usage.stop()
  const sr = mgr.getSession('sess-legacy-replay')
  const thread = threads.createThread(sr.store, { title: 'legacy replay', cwd: work })
  // Construct a b18-shape replay: serialized items alone <= 200000 bytes, but adding
  // { truncated, capturedAt } pushes the complete route payload over 200000 bytes.
  const capturedAt = '2026-12-31T00:00:00.000Z'
  const overhead = Buffer.byteLength(JSON.stringify({ items: [], truncated: false, capturedAt }), 'utf8') - Buffer.byteLength('[]', 'utf8')
  const itemBase = Buffer.byteLength(JSON.stringify([{ role: 'assistant', text: '' }]), 'utf8')
  const textLen = 200000 - overhead + 1 - itemBase
  const legacyItems = [{ role: 'assistant', text: 'x'.repeat(textLen) }]
  assert.ok(Buffer.byteLength(JSON.stringify(legacyItems), 'utf8') <= 200000, 'legacy items alone fit the old cap')
  assert.ok(Buffer.byteLength(JSON.stringify({ items: legacyItems, truncated: false, capturedAt }), 'utf8') > 200000, 'legacy full payload exceeds the new cap')
  thread.replay = { items: legacyItems, truncated: false, capturedAt }
  mgr.saveNow(sr)
  await mgr.stop()

  // Reload from disk as an upgraded process would.
  const mgr2 = new KimiManager({ settings: settings({ kapContinuationEnabled: true }), getSessionCwd: () => work, kapClientFactory: async () => fakeKap({ list: [], get: [] }) })
  mgr2.usage.stop()
  const replay = mgr2.getThreadReplay('sess-legacy-replay', thread.id)
  const bytes = Buffer.byteLength(JSON.stringify(replay), 'utf8')
  assert.ok(bytes <= 200000, `reloaded replay payload must stay <= 200000 bytes, got ${bytes}`)
  assert.equal(replay.truncated, true)
  assert.equal(replay.capturedAt, capturedAt)
  assert.ok(replay.items.length > 0, 'trimmed replay keeps what still fits')
  // Ordinary state payloads must still not carry the full replay.
  const state = JSON.stringify(mgr2.state('sess-legacy-replay'))
  assert.ok(!state.includes('xxxx'), 'state payload must not leak replay text')
  await mgr2.stop()
})

test('routes expose opt-in KAP endpoints and replay without leaking every state payload', () => {
  const routes = fs.readFileSync(path.join(here, '..', 'lib', 'routes.js'), 'utf8')
  assert.match(routes, /\/kimi\/api\/kap\/status/u)
  assert.match(routes, /\/kimi\/api\/kap\/sessions/u)
  assert.match(routes, /\/kimi\/api\/kap\/import/u)
  assert.match(routes, /\/threads\/.*\/replay|seg\[2\] === 'replay'/u)
  const client = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  assert.match(client, /label\.kap\.enabled/u)
  assert.match(client, /btn\.kap\.import/u)
  assert.match(client, /label\.replay\.open/u)
})
