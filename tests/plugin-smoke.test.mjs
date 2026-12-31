/**
 * tests/plugin-smoke.test.mjs — loads the real `index.js` Cordis entry with a stub host ctx
 * (webServer/tools/sessions/effect), serves the registered `/kimi/api` prefix handler over a
 * real local HTTP server, and drives one task through a model tool. This catches wiring
 * mistakes between index.js, routes.js, tools.js and manager.js that unit tests cannot.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-use-kimi-smoke-'))
const work = path.join(root, 'work')
fs.mkdirSync(work, { recursive: true })
process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-home')
process.env.KIMI_CODE_HOME = path.join(root, 'kimi-home')
fs.mkdirSync(process.env.DSH_USE_KIMI_HOME, { recursive: true })
fs.writeFileSync(path.join(process.env.DSH_USE_KIMI_HOME, 'settings.json'), JSON.stringify({
  kimiBin: path.join(here, 'fake-kimi.cmd'),
  defaultCwd: work,
  idleMinutes: 0,
  usagePollSeconds: 0,
}))

const plugin = await import('../index.js')

test('plugin apply registers routes + six tools, serves /kimi/api/state, and runs handoff + followup via tools', async () => {
  assert.equal(plugin.name, 'dsh-use-kimi')
  assert.deepEqual(plugin.inject, ['webServer', 'tools', 'sessions'])

  const routes = []
  const tools = []
  const disposers = []
  const ctx = {
    effect(fn, label) {
      const d = fn()
      if (typeof d === 'function') disposers.push({ label, d })
      return () => { if (typeof d === 'function') d() }
    },
    webServer: {
      register(route) { routes.push(route); return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1) } },
    },
    tools: {
      register(def) { tools.push(def); return () => { const i = tools.indexOf(def); if (i >= 0) tools.splice(i, 1) } },
    },
    sessions: {
      get(id) { return id === 'dsh-sess-1' ? { header: { cwd: work } } : undefined },
    },
  }
  plugin.apply(ctx)
  // routes disposer is registered through ctx.effect too; collect effect-returned disposers only
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/kimi/api')
  assert.equal(routes[0].kind, 'prefix')
  assert.deepEqual(tools.map((t) => t.name), ['kimi_handoff', 'kimi_followup', 'kimi_status', 'kimi_wait', 'kimi_cancel', 'kimi_usage'])
  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
  }

  const server = http.createServer((req, res) => {
    if (String(req.url || '').startsWith('/kimi/api')) return routes[0].handler(req, res)
    res.statusCode = 404
    res.end('not found')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const state = await fetch(`${base}/kimi/api/state?sessionId=dsh-sess-1`).then((r) => r.json())
    assert.equal(state.ok, true)
    assert.equal(state.dshSessionId, 'dsh-sess-1')
    assert.deepEqual(state.threads, [])

    const selfcheck = await fetch(`${base}/kimi/api/selfcheck`).then((r) => r.json())
    assert.equal(selfcheck.ok, true)
    assert.equal(selfcheck.report.checks.length, 7)
    assert.ok(selfcheck.report.checks.some((c) => c.id === 'kimiVersion' && c.status === 'ok'))
    assert.ok(selfcheck.report.checks.some((c) => c.id === 'settingsDir' && c.status === 'ok'))

    const handoff = tools.find((t) => t.name === 'kimi_handoff')
    const out = await handoff.execute({ prompt: '请评审方案正文', title: '冒烟测试', wait: 30 }, { agent: { id: 'dsh-sess-1' } })
    assert.equal(out.timedOut, false)
    assert.equal(out.task.status, 'completed', out.task.error || '')
    assert.match(out.task.resultText, /完成/)
    assert.match(out.task.prompt, /## 任务/)

    const after = await fetch(`${base}/kimi/api/state?sessionId=dsh-sess-1`).then((r) => r.json())
    assert.equal(after.threads.length, 1)
    assert.equal(after.thread.tasks.length, 1)
    assert.equal(after.thread.tasks[0].status, 'completed')

    // Security: the model-facing handoff tool cannot choose/raise the permission mode.
    const handoffTool = tools.find((t) => t.name === 'kimi_handoff')
    assert.equal(handoffTool.parameters.properties.mode, undefined)
    // v0.4.1: handoff no longer exposes `kind`; follow-ups go through kimi_followup.
    assert.equal(handoffTool.parameters.properties.kind, undefined)

    // kimi_followup appends to the SAME thread/task list instead of creating a new thread.
    const followupTool = tools.find((t) => t.name === 'kimi_followup')
    const follow = await followupTool.execute({ taskId: out.task.taskId, prompt: '再补充一点细节', wait: 30 }, { agent: { id: 'dsh-sess-1' } })
    assert.equal(follow.timedOut, false)
    assert.equal(follow.threadId, out.threadId)
    assert.equal(follow.task.kind, 'followup')
    assert.equal(follow.task.status, 'completed', follow.task.error || '')
    assert.equal(follow.busy, false)
    // Cross-session isolation: another DSH session cannot follow up on this task.
    await assert.rejects(
      () => followupTool.execute({ taskId: out.task.taskId, prompt: '越权追问', wait: 0 }, { agent: { id: 'dsh-sess-2' } }),
      /不属于当前 DSH 会话/,
    )
    const afterFollow = await fetch(`${base}/kimi/api/state?sessionId=dsh-sess-1`).then((r) => r.json())
    assert.equal(afterFollow.threads.length, 1)
    assert.equal(afterFollow.thread.tasks.length, 2)
    assert.deepEqual(afterFollow.thread.tasks.map((t) => t.kind), ['handoff', 'followup'])

    // Security: SSE requires a sessionId and only receives its own session's events.
    const noSid = await fetch(`${base}/kimi/api/events`)
    assert.equal(noSid.status, 400)
    await noSid.text()

    const ac = new AbortController()
    const streamRes = await fetch(`${base}/kimi/api/events?sessionId=dsh-sess-1`, { signal: ac.signal })
    assert.equal(streamRes.status, 200)
    assert.match(String(streamRes.headers.get('content-type')), /text\/event-stream/)
    const reader = streamRes.body.getReader()
    const decoder = new TextDecoder()
    let seen = ''
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          seen += decoder.decode(value, { stream: true })
        }
      } catch { /* aborted */ }
    })()
    await new Promise((r) => setTimeout(r, 50))
    await handoff.execute({ prompt: '本会话的隔离验证', title: '隔离-A', wait: 30 }, { agent: { id: 'dsh-sess-1' } })
    await new Promise((r) => setTimeout(r, 100))
    await handoff.execute({ prompt: '另一个会话的隔离验证', title: '隔离-B', wait: 30 }, { agent: { id: 'dsh-sess-2' } })
    await new Promise((r) => setTimeout(r, 150))
    ac.abort()
    await pump
    assert.ok(seen.includes('"type":"panel-token"'), 'SSE should disclose the panel approval token')
    assert.ok(seen.includes('dsh-sess-1'), 'SSE did not receive own session events')
    assert.ok(seen.includes('隔离-A'), 'SSE did not receive own session task')
    assert.ok(!seen.includes('dsh-sess-2'), 'SSE leaked another session event')
    assert.ok(!seen.includes('隔离-B'), 'SSE leaked another session task')

    // cross-origin rejected
    const cross = await fetch(`${base}/kimi/api/state?sessionId=dsh-sess-1`, { headers: { origin: 'http://evil.example' } })
    assert.equal(cross.status, 403)

    // no approval tool exists
    assert.ok(!tools.some((t) => /approve|resolve|permission/i.test(t.name)))

    // POST settings route updates disk settings
    const setRes = await fetch(`${base}/kimi/api/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ idleMinutes: 7 }),
    }).then((r) => r.json())
    assert.equal(setRes.ok, true)
    assert.equal(setRes.settings.idleMinutes, 7)

    // State-changing calls without Origin (non-browser / model shell) are rejected.
    const noOrigin = await fetch(`${base}/kimi/api/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idleMinutes: 8 }),
    })
    assert.equal(noOrigin.status, 403)
    await noOrigin.text()

    // Approval from a browser origin but without the live panel token is rejected.
    const noToken = await fetch(`${base}/kimi/api/permissions/perm-x/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ sessionId: 'dsh-sess-1', optionId: 'allow_once' }),
    })
    assert.equal(noToken.status, 403)
    assert.match(await noToken.text(), /侧栏/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const { d } of disposers) {
      try { await d() } catch { /* ignore */ }
    }
  }
})
