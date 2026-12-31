/**
 * tests/selfcheck.test.mjs — v0.5.0 B1 diagnostics.
 *
 * The self-check must be genuinely read-only: no settings dir creation, no `kimi web`
 * spawn, only `kimi --version` + ACP `initialize` (never session/new or prompt), and the
 * report must never echo tokens or environment secrets.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-use-kimi-selfcheck-'))
const work = path.join(root, 'work')
fs.mkdirSync(work, { recursive: true })
const fakeKimi = path.join(here, 'fake-kimi.cmd')
const { runSelfcheck } = await import('../lib/selfcheck.js')
const { AcpClient } = await import('../lib/acp.js')
const { settingsDir, settingsPath } = await import('../lib/settings.js')

function makeKimiHome(name) {
  const home = path.join(root, name)
  fs.mkdirSync(path.join(home, 'server', 'instances'), { recursive: true })
  fs.mkdirSync(path.join(home, 'credentials'), { recursive: true })
  return home
}

function writeInstance(kimiHome, port) {
  fs.writeFileSync(path.join(kimiHome, 'server', 'instances', 'test.json'), JSON.stringify({
    server_id: 'test-server', port, host: '127.0.0.1', product: 'kimi-code', host_version: '9.9.9', started_at: Date.now(),
  }))
}

async function startKap(account = { nickname: 'tester', userLevelName: 'pro', region: 'CN' }) {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push(req.url)
    if (req.url === '/api/v1/oauth/usage') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 0, data: { kind: 'ok', quota: { usages: {
        limit5h: { usedRatio: 0.1, resetAt: '2027-01-01T05:00:00.000Z' },
        limit7d: { usedRatio: 0.2, resetAt: '2027-01-07T00:00:00.000Z' },
        monthTotal: { usedRatio: 0.3, resetAt: '2027-02-01T00:00:00.000Z' },
      } } } }))
      return
    }
    if (req.url === '/api/v1/oauth/userinfo') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 0, data: { userInfo: account } }))
      return
    }
    res.statusCode = 404
    res.end('no')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, seen, port: server.address().port }
}

test('selfcheck: green path is read-only, reports every check, and never leaks tokens', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  const kimiHome = makeKimiHome('kimi-green')
  const dshHome = path.join(root, 'dsh-green')
  process.env.KIMI_CODE_HOME = kimiHome
  process.env.DSH_USE_KIMI_HOME = dshHome
  const secretToken = 'tok-selfcheck-secret-9f3a'
  const credentialSecret = 'cred-secret-xyz'
  fs.writeFileSync(path.join(kimiHome, 'server.token'), secretToken)
  fs.writeFileSync(path.join(kimiHome, 'credentials', 'kimi-code.json'), JSON.stringify({ access_token: credentialSecret }))
  const kap = await startKap()
  writeInstance(kimiHome, kap.port)
  const logFile = path.join(root, 'acp-green.log')
  process.env.FAKE_LOG = logFile
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: fakeKimi, defaultCwd: work },
      ctx: { get: (key) => (key === 'profileContext' ? { name: 'web', dir: work, runtimeVersion: '0.4.0-rc.2' } : undefined) },
      timeouts: { version: 3000, acpInit: 5000, kap: 2000 },
    })
    assert.equal(report.ok, true)
    assert.deepEqual(report.checks.map((c) => c.id), [
      'kimiVersion', 'acpInitialize', 'acpLogin', 'kapLogin', 'kapUsage', 'settingsDir', 'dshProfile',
    ])
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]))
    assert.equal(byId.kimiVersion.status, 'ok')
    assert.match(byId.kimiVersion.summary, /fake/u)
    assert.equal(byId.acpInitialize.status, 'ok')
    assert.equal(byId.acpLogin.status, 'unknown')
    assert.match(byId.acpLogin.summary, /凭据存在/u)
    assert.equal(byId.kapLogin.status, 'ok')
    assert.match(byId.kapLogin.summary, /tester/u)
    assert.equal(byId.kapUsage.status, 'ok')
    assert.match(byId.kapUsage.summary, /5h 10%/u)
    assert.equal(byId.settingsDir.status, 'ok')
    assert.equal(byId.dshProfile.status, 'ok')
    assert.match(byId.dshProfile.summary, /0\.4\.0-rc\.2/u)
    // Report carries no token/credential/authorization material.
    const json = JSON.stringify(report)
    assert.ok(!json.includes(secretToken), 'server token must never appear in report')
    assert.ok(!json.includes(credentialSecret), 'credential file contents must never appear in report')
    assert.ok(!/authorization|bearer/i.test(json), 'authorization headers must never appear in report')
    // Read-only: settings dir/file were not created.
    assert.equal(fs.existsSync(dshHome), false, 'self-check must not create the settings dir')
    assert.equal(fs.existsSync(settingsPath()), false)
    // ACP probe did initialize only — no session/new, no prompt.
    const log = fs.readFileSync(logFile, 'utf8')
    assert.match(log, /initialize/u)
    assert.ok(!/session\/new|session\/prompt/u.test(log), 'self-check must not create sessions or prompt')
    assert.ok(kap.seen.every((u) => u === '/api/v1/oauth/usage' || u === '/api/v1/oauth/userinfo'))
  } finally {
    kap.server.close()
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
    delete process.env.FAKE_LOG
  }
})

test('selfcheck: a broken kimi bin fails only its own checks and still completes the rest', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-broken')
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-broken')
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: path.join(root, 'definitely-missing-kimi.exe'), defaultCwd: work },
      timeouts: { version: 1000, acpInit: 1000, kap: 500 },
    })
    assert.equal(report.ok, false)
    assert.equal(report.checks.length, 7)
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]))
    assert.equal(byId.kimiVersion.status, 'fail')
    assert.equal(byId.acpInitialize.status, 'fail')
    assert.equal(byId.kapLogin.status, 'warn')
    assert.equal(byId.kapUsage.status, 'warn')
    assert.equal(byId.settingsDir.status, 'ok')
    assert.equal(byId.dshProfile.status, 'warn')
  } finally {
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: ACP initialize timeout is reported and the child process is cleaned up', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-noinit')
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-noinit')
  const pidFile = path.join(root, 'noinit.pid')
  process.env.FAKE_NO_INIT = '1'
  process.env.FAKE_PID_FILE = pidFile
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: fakeKimi, defaultCwd: work },
      timeouts: { version: 3000, acpInit: 800, kap: 300 },
    })
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]))
    assert.equal(byId.kimiVersion.status, 'ok')
    assert.equal(byId.acpInitialize.status, 'fail')
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    assert.ok(Number.isInteger(pid) && pid > 0)
    let alive = true
    for (let i = 0; i < 30; i += 1) {
      try { process.kill(pid, 0) } catch { alive = false; break }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (alive) { try { process.kill(pid) } catch { /* ignore */ } }
    assert.equal(alive, false, 'self-check must stop the temporary kimi acp child on timeout')
  } finally {
    delete process.env.FAKE_NO_INIT
    delete process.env.FAKE_PID_FILE
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: invalid settings.json is reported fail without rewriting the file', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  const dshHome = path.join(root, 'dsh-invalid-settings')
  fs.mkdirSync(dshHome, { recursive: true })
  const file = path.join(dshHome, 'settings.json')
  fs.writeFileSync(file, '{ this is not json')
  const before = fs.readFileSync(file, 'utf8')
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-invalid-settings')
  process.env.DSH_USE_KIMI_HOME = dshHome
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: fakeKimi, defaultCwd: work },
      timeouts: { version: 3000, acpInit: 3000, kap: 300 },
    })
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]))
    assert.equal(byId.settingsDir.status, 'fail')
    assert.match(byId.settingsDir.summary, /无法解析/u)
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'invalid settings must not be rewritten')
    assert.equal(report.ok, false)
  } finally {
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: token material from version stderr and ACP error.data is redacted', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-leak')
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-leak')
  process.env.FAKE_INIT_ERROR_DATA = '1'
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: fakeKimi, defaultCwd: work },
      timeouts: { version: 2000, acpInit: 2000, kap: 300 },
    })
    const json = JSON.stringify(report)
    assert.ok(!json.includes('fake-init-access-token'), 'access_token must be redacted')
    assert.ok(!json.includes('fake-init-server-token'), 'server_token must be redacted')
    assert.ok(!json.includes('fake-init-token'), 'Authorization bearer value must be redacted')
    assert.ok(!/Bearer\s+(?!\[redacted\])/i.test(json), 'no raw Bearer value may survive')
    assert.ok(!/access_token"\s*:\s*"(?!\[redacted\])/.test(json), 'JSON access_token must not survive')
  } finally {
    delete process.env.FAKE_INIT_ERROR_DATA
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: JSON-only token material is redacted even without an Authorization header', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-json-leak')
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-json-leak')
  process.env.FAKE_VERSION_JSON_TOKEN = '1'
  process.env.FAKE_INIT_JSON_ONLY = '1'
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: fakeKimi, defaultCwd: work },
      timeouts: { version: 2000, acpInit: 2000, kap: 300 },
    })
    const json = JSON.stringify(report)
    assert.ok(!json.includes('tok-json-leak'), 'quoted JSON access_token from version stderr must be redacted')
    assert.ok(!json.includes('fake-json-access-token'), 'quoted JSON access_token from ACP error.data must be redacted')
    assert.ok(!json.includes('fake-json-server-token'), 'quoted JSON server_token from ACP error.data must be redacted')
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]))
    assert.equal(byId.kimiVersion.status, 'fail')
    assert.equal(byId.acpInitialize.status, 'fail')
  } finally {
    delete process.env.FAKE_VERSION_JSON_TOKEN
    delete process.env.FAKE_INIT_JSON_ONLY
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: facts payloads are recursively redacted when a successful response carries a token', async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  const kimiHome = makeKimiHome('kimi-facts')
  process.env.KIMI_CODE_HOME = kimiHome
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-facts')
  fs.writeFileSync(path.join(kimiHome, 'server.token'), 'facts-server-token')
  const kap = await startKap({ nickname: 'token=kap-facts-secret', userLevelName: 'pro', region: 'CN' })
  writeInstance(kimiHome, kap.port)
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: fakeKimi, defaultCwd: work },
      ctx: { get: (key) => (key === 'profileContext' ? { name: 'web', dir: work, runtimeVersion: '0.4.0-rc.2' } : undefined) },
      timeouts: { version: 3000, acpInit: 5000, kap: 2000 },
    })
    const kapLogin = report.checks.find((c) => c.id === 'kapLogin')
    assert.equal(kapLogin.status, 'ok')
    assert.ok(!JSON.stringify(kapLogin.summary).includes('kap-facts-secret'), 'summary must be redacted')
    assert.equal(kapLogin.facts.account.nickname, 'token=[redacted]', 'facts must be redacted too')
    const json = JSON.stringify(report)
    assert.ok(!json.includes('kap-facts-secret'), 'token must not survive in facts or the full report')
  } finally {
    kap.server.close()
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: a wrapper that exits after spawning a grandchild is tree-swept', { skip: process.platform !== 'win32' }, async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-tree')
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-tree')
  const bad = path.join(root, 'bad-kimi.cmd')
  fs.writeFileSync(bad, [
    '@echo off',
    'if "%~1"=="--version" (echo fake 0.0.1 & exit /b 0)',
    'start "" /b cmd /d /s /c "ping -n 1234 127.0.0.61 >nul"',
    'exit /b 1',
  ].join('\r\n'))
  const ps = (script) => {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' })
  }
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: bad, defaultCwd: work },
      timeouts: { version: 2000, acpInit: 1500, kap: 300 },
    })
    assert.equal(report.ok, false)
    await new Promise((r) => setTimeout(r, 1200))
    const found = ps('(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "PING.EXE" -and $_.CommandLine -like "*1234 127.0.0.61*" } | Measure-Object).Count')
    assert.equal(Number(found.trim()), 0, 'orphaned grandchild must be killed by the tree sweep')
  } finally {
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('selfcheck: a --version wrapper that leaves a grandchild is tree-swept', { skip: process.platform !== 'win32' }, async () => {
  const oldHome = process.env.KIMI_CODE_HOME
  const oldDshHome = process.env.DSH_USE_KIMI_HOME
  process.env.KIMI_CODE_HOME = makeKimiHome('kimi-version-tree')
  process.env.DSH_USE_KIMI_HOME = path.join(root, 'dsh-version-tree')
  const bad = path.join(root, 'bad-version-kimi.cmd')
  fs.writeFileSync(bad, [
    '@echo off',
    'if "%~1"=="--version" (',
    '  start "" /b cmd /d /s /c "ping -n 1234 127.0.0.62 >nul"',
    '  echo fake 0.0.1',
    '  exit /b 0',
    ')',
    'exit /b 1',
  ].join('\r\n'))
  const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' })
  try {
    const report = await runSelfcheck({
      settings: { kimiBin: bad, defaultCwd: work },
      timeouts: { version: 2000, acpInit: 1000, kap: 300 },
    })
    assert.equal(report.ok, false)
    await new Promise((r) => setTimeout(r, 1200))
    const found = ps('(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "PING.EXE" -and $_.CommandLine -like "*1234 127.0.0.62*" } | Measure-Object).Count')
    assert.equal(Number(found.trim()), 0, 'version wrapper grandchild must be killed by the tree sweep')
  } finally {
    process.env.KIMI_CODE_HOME = oldHome
    process.env.DSH_USE_KIMI_HOME = oldDshHome
  }
})

test('acp: stop sweeps a grandchild even when the direct child exits inside the 600ms window', { skip: process.platform !== 'win32' }, async () => {
  const childPidFile = path.join(root, 'stop-child.pid')
  const client = new AcpClient({
    bin: fakeKimi,
    cwd: work,
    env: { FAKE_STOP_SPAWN_CHILD: '1', FAKE_CHILD_PID_FILE: childPidFile },
    initTimeoutMs: 3000,
  })
  await client.start()
  await client.stop()
  await new Promise((r) => setTimeout(r, 1200))
  const pid = Number(fs.readFileSync(childPidFile, 'utf8'))
  assert.ok(Number.isInteger(pid) && pid > 0)
  let alive = true
  for (let i = 0; i < 30; i += 1) {
    try { process.kill(pid, 0) } catch { alive = false; break }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (alive) { try { process.kill(pid) } catch { /* ignore */ } }
  assert.equal(alive, false, 'stop must sweep the tree even when the direct child exits before 600ms')
})
