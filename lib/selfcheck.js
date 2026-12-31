/**
 * lib/selfcheck.js — read-only diagnostics behind the panel's "运行自检" button.
 *
 * Why a separate module: the panel needs to answer "is the Kimi side service usable right
 * now, and if not why" without mutating anything. Every check here is independent:
 *   - it never creates directories, writes settings or touches Kimi session files;
 *   - it never spawns `kimi web` (KAP checks only read already-advertised loopback instances);
 *   - the ACP probe starts a temp `kimi acp`, performs only `initialize` (never session/new or
 *     prompt), and always stops the child (process tree on Windows) in a `finally`;
 *   - a failed check never prevents the remaining checks from running;
 *   - the returned report never contains tokens, Authorization headers, or environment values.
 *
 * Login status is reported honestly: ACP has no read-only login-status RPC, so a successful
 * `initialize` only proves the executable speaks ACP. When credentials exist on disk but
 * cannot be verified, the status is `unknown` ("凭据存在，登录未验证") — never a fake green.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { AcpClient, resolveKimiBin, spawnSpec, sweepProcessTree } from './acp.js'
import { fetchKapLogin, fetchUsageOnce, kimiHome } from './usage.js'
import { legacySettingsPath, loadSettings, settingsDir, settingsPath } from './settings.js'

const DEFAULT_TIMEOUTS = { version: 4000, acpInit: 8000, kap: 3000 }
const STATUSES = new Set(['ok', 'warn', 'fail', 'unknown'])

function pluginVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : ''
  } catch {
    return ''
  }
}

function sanitize(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\bAuthorization\s*[:=]\s*[^\r\n]+/gi, 'Authorization: [redacted]')
    // JSON / quoted forms: {"access_token":"..."} or {'server_token': '...'}
    .replace(/(["'])(access[_-]?token|refresh[_-]?token|server[_-]?token|api[_-]?key|token)\1\s*:\s*(["'])(?:[^"'\\]|\\.)*\3/gi, '$1$2$1:"[redacted]"')
    .replace(/\b(access[_-]?token|refresh[_-]?token|server[_-]?token|api[_-]?key|token)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]')
    .replace(/\b[a-f0-9]{32,}\b/gi, '[redacted]')
}

function clip(value, max = 300) {
  const s = sanitize(value).trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/**
 * Redact every string inside a check's `facts` payload.
 *
 * Why: `summary`/`detail` are clipped through `sanitize()`, but facts can carry free-form
 * strings from external systems (ACP `agentInfo`, KAP account fields, paths). A token or
 * credential-looking value that arrives in a successful response must never survive in the
 * full `JSON.stringify(report)` either. Bounds keep the report small and predictable.
 */
function sanitizeFacts(value, depth = 0) {
  if (depth > 6) return '[omitted]'
  if (typeof value === 'string') {
    const s = sanitize(value)
    return s.length > 500 ? `${s.slice(0, 500)}…` : s
  }
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => sanitizeFacts(v, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeFacts(v, depth + 1)
    return out
  }
  return value
}

function probeCwd(settings) {
  try {
    const configured = String(settings.defaultCwd || '').trim()
    if (configured && fs.statSync(configured).isDirectory()) return configured
  } catch {
    /* fall through */
  }
  return os.homedir()
}

function killChildTree(child) {
  return new Promise((resolve) => {
    if (!child || !child.pid) return resolve()
    try {
      if (process.platform === 'win32') {
        sweepProcessTree(child.pid).then(() => {
          try { child.kill() } catch { /* ignore */ }
          resolve()
        }).catch(() => resolve())
        return
      }
      child.kill('SIGKILL')
      resolve()
    } catch {
      try { child.kill() } catch { /* ignore */ }
      resolve()
    }
  })
}

/** Run `<kimi> --version` through the same launcher rules as `kimi acp`. */
function runVersion(settings, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const bin = resolveKimiBin(settings.kimiBin)
    let spec
    try {
      spec = spawnSpec(bin, ['--version'], cwd, process.env)
    } catch (err) {
      resolve({ ok: false, bin, error: err && err.message ? err.message : String(err) })
      return
    }
    let settled = false
    let stdout = ''
    let stderr = ''
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    let child
    try {
      child = spawn(spec.command, spec.argv, { ...spec.options, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ ok: false, bin, error: err && err.message ? err.message : String(err) })
      return
    }
    const timer = setTimeout(async () => {
      await killChildTree(child)
      finish({ ok: false, bin, timedOut: true, error: `版本查询超时（${timeoutMs}ms）` })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { if (stdout.length < 4096) stdout += chunk })
    child.stderr.on('data', (chunk) => { if (stderr.length < 4096) stderr += chunk })
    child.on('error', async (err) => {
      await killChildTree(child)
      finish({ ok: false, bin, error: err.message })
    })
    child.on('exit', async (code, signal) => {
      // A version shim may spawn children and exit; sweep them even after the direct child
      // is gone (Windows). On other platforms kill() is a no-op here.
      await killChildTree(child)
      if (code === 0) finish({ ok: true, bin, output: clip((stdout || stderr).split(/\r?\n/)[0], 120) })
      else finish({ ok: false, bin, error: clip((stderr || stdout || `exit ${code === null ? signal : code}`).split(/\r?\n/)[0], 200) })
    })
  })
}

async function checkKimiVersion(settings, cwd, timeoutMs) {
  const res = await runVersion(settings, cwd, timeoutMs)
  if (res.ok) {
    return {
      status: 'ok',
      summary: res.output ? `${res.output}` : 'kimi --version 成功',
      facts: { bin: res.bin, output: res.output || '' },
    }
  }
  return {
    status: 'fail',
    summary: `版本查询失败：${res.error || '未知错误'}`,
    facts: { bin: res.bin, timedOut: Boolean(res.timedOut) },
  }
}

async function checkAcpInitialize(settings, cwd, timeoutMs, version) {
  const client = new AcpClient({
    bin: settings.kimiBin,
    cwd,
    clientInfo: { name: 'dsh-use-kimi-selfcheck', version },
    initTimeoutMs: timeoutMs,
    log: () => {},
  })
  try {
    await client.start()
    const init = client.initResult && typeof client.initResult === 'object' ? client.initResult : {}
    const agent = init.agentInfo && typeof init.agentInfo === 'object' ? init.agentInfo : {}
    const name = agent.name ? String(agent.name) : ''
    const agentVersion = agent.version ? String(agent.version) : ''
    const proto = init.protocolVersion !== undefined ? `协议 v${init.protocolVersion}` : '协议未知'
    return {
      status: 'ok',
      summary: `initialize 成功（${proto}${name ? `，${name}${agentVersion ? ` ${agentVersion}` : ''}` : ''}）`,
      facts: { protocolVersion: init.protocolVersion ?? null, agentName: name, agentVersion },
    }
  } catch (err) {
    return {
      status: 'fail',
      summary: `initialize 失败：${clip(err && err.message ? err.message : err, 220)}`,
    }
  } finally {
    // Always stop, even when start() failed part-way (start() already stops on its own error,
    // stop() is idempotent) so a self-check can never leave a `kimi acp` child behind.
    try { await client.stop('自检结束') } catch { /* ignore */ }
  }
}

function checkAcpLogin() {
  const file = path.join(kimiHome(), 'credentials', 'kimi-code.json')
  let exists = false
  try { exists = fs.statSync(file).isFile() } catch { exists = false }
  if (exists) {
    return {
      status: 'unknown',
      summary: '凭据存在，登录未验证',
      detail: 'ACP 没有只读的登录状态查询；initialize 成功只能证明 Kimi 能启动 ACP，不能证明账号已登录。',
      facts: { credentialFile: file, exists: true },
    }
  }
  return {
    status: 'warn',
    summary: '未找到凭据文件，ACP 登录状态未验证',
    facts: { credentialFile: file, exists: false },
  }
}

async function checkKapLogin(timeoutMs) {
  const res = await fetchKapLogin({ timeoutMs })
  if (res.available && res.account) {
    const bits = [res.account.nickname, res.account.levelName, res.account.region].filter(Boolean).join(' / ')
    // Whitelist the fields we display; unknown account properties never enter the report.
    const account = {
      nickname: res.account.nickname ? String(res.account.nickname) : '',
      levelName: res.account.levelName ? String(res.account.levelName) : '',
      region: res.account.region ? String(res.account.region) : '',
    }
    return {
      status: 'ok',
      summary: `KAP 登录可用${bits ? `（${bits}）` : ''}`,
      facts: { account },
    }
  }
  if (res.available) {
    return { status: 'warn', summary: 'KAP 服务可达，但账号信息未返回（登录未验证）' }
  }
  return { status: 'warn', summary: `KAP 登录未验证：${clip(res.reason || '未知原因', 180)}` }
}

async function checkKapUsage(timeoutMs) {
  const u = await fetchUsageOnce({ timeoutMs })
  if (u.available) {
    const bits = (Array.isArray(u.windows) ? u.windows : []).map((w) => `${w.label} ${Math.round(w.usedRatio * 100)}%`).join(' · ')
    return {
      status: 'ok',
      summary: bits ? `用量可用（${bits}）` : '用量可用',
      facts: {
        pressure: u.pressure || 'unknown',
        stale: Boolean(u.stale),
        fetchedAt: u.fetchedAt || null,
        windows: (Array.isArray(u.windows) ? u.windows : []).map((w) => ({
          label: w.label,
          usedRatio: w.usedRatio,
          resetAt: w.resetAt || null,
        })),
      },
    }
  }
  return {
    status: 'warn',
    summary: `KAP 用量不可用：${clip(u.reason || '未知原因', 180)}`,
    facts: { stale: Boolean(u.stale), fetchedAt: u.fetchedAt || null },
  }
}

function checkSettingsDir() {
  const dir = settingsDir()
  const file = settingsPath()
  const legacy = legacySettingsPath()
  let dirExists = false
  let fileExists = false
  let legacyExists = false
  try { dirExists = fs.existsSync(dir) } catch { dirExists = false }
  try { fileExists = fs.statSync(file).isFile() } catch { fileExists = false }
  try { legacyExists = fs.statSync(legacy).isFile() } catch { legacyExists = false }
  const facts = {
    dir,
    settingsFile: file,
    dirExists,
    settingsFileExists: fileExists,
    settingsFileState: fileExists ? 'unknown' : 'absent',
    legacyFileExists: legacyExists,
  }
  if (!fileExists) {
    return {
      status: 'ok',
      summary: '设置文件尚未创建（首次保存设置时创建；本次自检未写入任何文件）',
      detail: legacyExists ? `检测到旧版设置文件：${legacy}` : '',
      facts,
    }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('settings.json 不是 JSON 对象')
    facts.settingsFileState = 'ok'
    return { status: 'ok', summary: '设置目录存在，settings.json 可解析', facts }
  } catch (err) {
    facts.settingsFileState = 'invalid'
    return {
      status: 'fail',
      summary: `settings.json 无法解析：${clip(err && err.message ? err.message : err, 180)}`,
      facts,
    }
  }
}

function checkDshProfile(ctx, version) {
  let profile = null
  try {
    profile = ctx && typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
  } catch {
    profile = null
  }
  if (!profile || typeof profile !== 'object') {
    return {
      status: 'warn',
      summary: '未获取到 DSH profileContext（可能不是由 dsh 启动）',
      facts: { pluginVersion: version },
    }
  }
  const runtimeVersion = profile.runtimeVersion ? String(profile.runtimeVersion) : ''
  const name = profile.name ? String(profile.name) : ''
  return {
    status: 'ok',
    summary: `DSH ${runtimeVersion || '版本未知'} · profile ${name || '未知'}`,
    facts: {
      runtimeVersion,
      profileName: name,
      profileDir: profile.dir ? String(profile.dir) : '',
      pluginVersion: version,
    },
  }
}

async function runCheck(id, title, fn) {
  try {
    const r = await fn()
    const status = r && STATUSES.has(r.status) ? r.status : 'fail'
    return {
      id,
      title,
      status,
      summary: clip(r && r.summary, 300),
      ...(r && r.detail ? { detail: clip(r.detail, 500) } : {}),
      ...(r && r.facts ? { facts: sanitizeFacts(r.facts) } : {}),
    }
  } catch (err) {
    return {
      id,
      title,
      status: 'fail',
      summary: clip(`自检异常：${err && err.message ? err.message : err}`, 300),
    }
  }
}

/**
 * Run every diagnostic once. Never throws: a broken check becomes a `fail` item and the
 * other checks still run. Options are dependency-injection seams for tests only.
 */
export async function runSelfcheck(options = {}) {
  const { ctx, manager, settings: settingsOverride, timeouts: timeoutOverride } = options
  let settings
  try {
    settings = settingsOverride || (manager && typeof manager.getSettings === 'function' ? manager.getSettings() : loadSettings())
  } catch {
    settings = {}
  }
  const timeouts = { ...DEFAULT_TIMEOUTS, ...(timeoutOverride || {}) }
  const version = pluginVersion()
  const cwd = probeCwd(settings)
  const checks = []
  checks.push(await runCheck('kimiVersion', 'Kimi 版本', () => checkKimiVersion(settings, cwd, timeouts.version)))
  checks.push(await runCheck('acpInitialize', 'ACP 初始化', () => checkAcpInitialize(settings, cwd, timeouts.acpInit, version)))
  checks.push(await runCheck('acpLogin', 'ACP 登录状态', () => checkAcpLogin()))
  checks.push(await runCheck('kapLogin', 'KAP 登录状态', () => checkKapLogin(timeouts.kap)))
  checks.push(await runCheck('kapUsage', 'KAP 用量', () => checkKapUsage(timeouts.kap)))
  checks.push(await runCheck('settingsDir', '设置目录', () => checkSettingsDir()))
  checks.push(await runCheck('dshProfile', 'DSH 版本 / profile', () => checkDshProfile(ctx, version)))
  return {
    ok: checks.every((c) => c.status !== 'fail'),
    checkedAt: new Date().toISOString(),
    pluginVersion: version,
    checks,
  }
}
