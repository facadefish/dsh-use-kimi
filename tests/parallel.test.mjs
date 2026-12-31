/**
 * tests/parallel.test.mjs — feasibility of the v0.5 "parallel multi-session subscription" item.
 *
 * Each thread owns one ACP child and one serial pump, so different threads (and different DSH
 * sessions) must be able to run independent Kimi tasks at the same time. The panel surfaces
 * one active thread per DSH session, while SSE subscribers are scoped to their own DSH session.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-use-kimi-parallel-'))
const work = path.join(root, 'work')
fs.mkdirSync(work, { recursive: true })
process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-home')
process.env.KIMI_CODE_HOME = path.join(root, 'kimi-home')

const { KimiManager } = await import('../lib/manager.js')
const { DEFAULT_SETTINGS } = await import('../lib/settings.js')

const settings = { ...DEFAULT_SETTINGS, kimiBin: path.join(here, 'fake-kimi.cmd'), idleMinutes: 0, usagePollSeconds: 0, defaultCwd: work }

function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      let ok = false
      try { ok = predicate() } catch { /* ignore */ }
      if (ok) return resolve()
      if (Date.now() - start > timeoutMs) return reject(new Error('timed out'))
      setTimeout(tick, 30)
    }
    tick()
  })
}

test('parallel: two threads in one DSH session run independent ACP tasks concurrently', async () => {
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  try {
    const a = mgr.createThread('sess-par-1', { title: 'A', cwd: work })
    const b = mgr.createThread('sess-par-1', { title: 'B', cwd: work })
    const ta = mgr.submitTask('sess-par-1', { threadId: a.id, prompt: '__SLOW__ A' }).task
    const tb = mgr.submitTask('sess-par-1', { threadId: b.id, prompt: '__SLOW__ B' }).task
    await waitFor(() => ta.status === 'running' && tb.status === 'running')
    const sr = mgr.getSession('sess-par-1')
    assert.equal(sr.runtimes.size, 2, 'two threads must own two runtimes')
    const ra = sr.runtimes.get(a.id)
    const rb = sr.runtimes.get(b.id)
    assert.equal(ra.activeTaskId, ta.id)
    assert.equal(rb.activeTaskId, tb.id)
    assert.ok(ra.client && ra.client.exited === false)
    assert.ok(rb.client && rb.client.exited === false)
    assert.notEqual(ra.client.pid, rb.client.pid, 'each thread must own its own kimi acp child')
  } finally {
    mgr.cancelTask('sess-par-1', mgr.getSession('sess-par-1').store.threads[0].tasks[0]?.id || '')
    await mgr.stop()
  }
})

test('parallel: SSE subscribers are scoped to their own DSH session', async () => {
  const mgr = new KimiManager({ settings, getSessionCwd: () => work })
  mgr.usage.stop()
  try {
    const eventsA = []
    const eventsB = []
    const resA = { writableEnded: false, write(s) { eventsA.push(JSON.parse(String(s).replace(/^data:\s*/, ''))); return true } }
    const resB = { writableEnded: false, write(s) { eventsB.push(JSON.parse(String(s).replace(/^data:\s*/, ''))); return true } }
    mgr.subscribers.set(resA, 'sess-sse-a')
    mgr.subscribers.set(resB, 'sess-sse-b')
    const thA = mgr.createThread('sess-sse-a', { title: 'A', cwd: work })
    mgr.createThread('sess-sse-b', { title: 'B', cwd: work })
    mgr.submitTask('sess-sse-b', { threadId: mgr.getSession('sess-sse-b').store.threads[0].id, prompt: 'hello b' })
    await waitFor(() => eventsB.some((e) => e.type === 'task'))
    await new Promise((r) => setTimeout(r, 120))
    assert.ok(eventsA.every((e) => e.dshSessionId === 'sess-sse-a'), 'session A must not receive session B events')
    assert.ok(eventsB.some((e) => e.type === 'threads' || e.type === 'task'))
    assert.ok(thA)
  } finally {
    await mgr.stop()
  }
})
