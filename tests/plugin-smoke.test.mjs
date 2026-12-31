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

test('plugin apply registers routes + five tools, serves /kimi/api/state, and runs a handoff via tool', async () => {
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
  assert.deepEqual(tools.map((t) => t.name), ['kimi_handoff', 'kimi_status', 'kimi_wait', 'kimi_cancel', 'kimi_usage'])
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

    // cross-origin rejected
    const cross = await fetch(`${base}/kimi/api/state?sessionId=dsh-sess-1`, { headers: { origin: 'http://evil.example' } })
    assert.equal(cross.status, 403)

    // no approval tool exists
    assert.ok(!tools.some((t) => /approve|resolve|permission/i.test(t.name)))

    // POST settings route updates disk settings
    const setRes = await fetch(`${base}/kimi/api/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idleMinutes: 7 }),
    }).then((r) => r.json())
    assert.equal(setRes.ok, true)
    assert.equal(setRes.settings.idleMinutes, 7)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const { d } of disposers) {
      try { await d() } catch { /* ignore */ }
    }
  }
})
