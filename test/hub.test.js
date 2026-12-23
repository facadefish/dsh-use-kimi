import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Hub } from '../lib/hub.js'

function makeHub(settings = {}, ctx = null) {
  return new Hub(ctx, {
    autoStart: false,
    defaultModel: '',
    defaultPermissionMode: 'manual',
    defaultCwd: '',
    pollMs: 5000,
    kimiBin: '',
    ...settings,
  })
}

test('defaultCwd prefers the explicit setting over the DSH working directory', () => {
  const hub = makeHub(
    { defaultCwd: 'C:/configured' },
    { workingDirectory: { get: () => 'C:/from-dsh' } },
  )
  assert.equal(hub.defaultCwd(), 'C:/configured')
})

test('defaultCwd falls back to the DSH working directory when unset', () => {
  const hub = makeHub({}, { workingDirectory: { get: () => 'C:/from-dsh' } })
  assert.equal(hub.defaultCwd(), 'C:/from-dsh')
})

test('usageWindows clamps ratios and pressure uses the tighter window', () => {
  const hub = makeHub()
  hub.usage = {
    quota: {
      usages: {
        limit5h: { usedRatio: 1.2, resetAt: 'later-5h' },
        limit7d: { usedRatio: -0.2, resetAt: 'later-7d' },
      },
    },
  }
  assert.deepEqual(hub.usageWindows(), [
    { key: 'limit5h', usedRatio: 1, remaining: 0, resetAt: 'later-5h' },
    { key: 'limit7d', usedRatio: 0, remaining: 1, resetAt: 'later-7d' },
  ])
  assert.equal(hub.pressure().level, 'critical')
})

test('a deleted session is not resurrected from the loaded-more cache', () => {
  const hub = makeHub()
  const deleted = { id: 'session-old', updated_at: '2026-01-01T00:00:00Z' }
  hub.sessions = [deleted]
  hub.sessionsExtra = [deleted]

  hub.applySessionEvent({ payload: { change: 'deleted', session: deleted } })
  hub.mergeFirstPage([])

  assert.deepEqual(hub.sessions, [])
  assert.deepEqual(hub.sessionsExtra, [])
})

test('an archived session is not resurrected from the loaded-more cache', () => {
  const hub = makeHub()
  const archived = { id: 'session-old', updated_at: '2026-01-01T00:00:00Z' }
  hub.sessions = [archived]
  hub.sessionsExtra = [archived]

  hub.applySessionEvent({ payload: { change: 'archived', session: archived } })
  hub.mergeFirstPage([])

  assert.deepEqual(hub.sessions, [])
  assert.deepEqual(hub.sessionsExtra, [])
})

test('a discovery completing after stop cannot reopen the connection', async () => {
  const originalReadFileSync = fs.readFileSync
  const originalReaddirSync = fs.readdirSync
  const originalFetch = globalThis.fetch
  let resolveProbe
  let socketCalls = 0
  const hub = makeHub()
  hub.openSocket = () => {
    socketCalls += 1
  }
  hub.pollSessions = async () => {}
  hub.refreshUsage = async () => {}
  hub.refreshModels = async () => {}
  hub.refreshUser = async () => {}

  try {
    fs.readFileSync = (file) => {
      if (String(file).endsWith('server.token')) return 'test-token'
      return JSON.stringify({ port: 1, host: '127.0.0.1' })
    }
    fs.readdirSync = () => ['instance.json']
    globalThis.fetch = () => new Promise((resolve) => {
      resolveProbe = resolve
    })

    const connecting = hub.connect()
    hub.stop()
    resolveProbe(new Response(null, { status: 200 }))

    assert.equal(await connecting, null)
    assert.equal(hub.api, null)
    assert.equal(socketCalls, 0)
  } finally {
    hub.stop()
    fs.readFileSync = originalReadFileSync
    fs.readdirSync = originalReaddirSync
    globalThis.fetch = originalFetch
  }
})
