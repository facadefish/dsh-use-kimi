/**
 * lib/usage.js — read-only quota/usage discovery through the local Kimi Code service (KAP).
 *
 * Why KAP stays at all: ACP has no quota method, while the local `kimi web` daemon exposes
 * `/api/v1/oauth/usage` (5h window, monthly quota, reset times). This module is deliberately
 * a pure reader:
 *   - it NEVER spawns `kimi web` or any process;
 *   - it never writes Kimi config, tokens or session files;
 *   - token stays in-process and is only sent to 127.0.0.1 instances found on this machine;
 *   - when no instance answers, the snapshot says `available:false` with a reason, keeping the
 *     last successful snapshot marked `stale` instead of inventing 0% or fake reset times.
 *
 * Custom `KIMI_CODE_HOME` is honoured here so the quota account matches the one the ACP child
 * (which inherits the same environment) is logged into.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function kimiHome() {
  return process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code')
}

export function tokenPath() {
  return path.join(kimiHome(), 'server.token')
}

export function instancesDir() {
  return path.join(kimiHome(), 'server', 'instances')
}

export function readToken() {
  try {
    const token = fs.readFileSync(tokenPath(), 'utf8').trim()
    return token || null
  } catch {
    return null
  }
}

/** Enumerate advertised loopback instances, desktop first then newest. */
export function readInstances() {
  const token = readToken()
  if (!token) return []
  let names = []
  try {
    names = fs.readdirSync(instancesDir()).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(path.join(instancesDir(), name), 'utf8'))
    } catch {
      continue
    }
    if (!raw || !raw.port) continue
    // The port is read from a file written by the Kimi daemon; only a plain TCP port may
    // be interpolated into the request origin (no path/header injection).
    const port = Number(raw.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    let host = String(raw.host || '127.0.0.1')
    // Only loopback is ever contacted; a wildcard bind means the daemon is local.
    if (host === '0.0.0.0' || host === '::' || host === '[::]' || host === 'localhost') host = '127.0.0.1'
    if (!(host === '127.0.0.1' || host === '::1' || host === '[::1]')) continue
    out.push({
      serverId: raw.server_id || name.replace(/\.json$/, ''),
      origin: `http://${host}:${port}`,
      product: String(raw.product || ''),
      version: String(raw.host_version || ''),
      startedAt: Number(raw.started_at) || 0,
      token,
    })
  }
  out.sort((a, b) => {
    const da = a.product === 'kimi-code-desktop' ? 1 : 0
    const db = b.product === 'kimi-code-desktop' ? 1 : 0
    if (da !== db) return db - da
    return b.startedAt - a.startedAt
  })
  return out
}

function normalizeUsagePayload(data, inst) {
  const usages = data && data.quota && data.quota.usages ? data.quota.usages : {}
  const windows = []
  for (const [key, label] of [
    ['limit5h', '5h'],
    ['limit7d', '7d'],
    ['monthTotal', 'month'],
  ]) {
    const w = usages[key]
    if (!w || typeof w.usedRatio !== 'number') continue
    windows.push({
      key,
      label,
      usedRatio: Math.max(0, Math.min(1, w.usedRatio)),
      remaining: Math.max(0, Math.min(1, 1 - w.usedRatio)),
      resetAt: w.resetAt || null,
    })
  }
  // Pressure is derived from the tightest remaining window (same thresholds as the
  // local Kimi skill): >=65% ample, >=35% normal, >=15% tight, else critical.
  const minRemaining = windows.length ? Math.min(...windows.map((w) => w.remaining)) : null
  const pressure = minRemaining === null
    ? 'unknown'
    : minRemaining >= 0.65 ? 'ample' : minRemaining >= 0.35 ? 'normal' : minRemaining >= 0.15 ? 'tight' : 'critical'
  const suggestion = pressure === 'critical'
    ? '告急：先停，等窗口重置后再派'
    : pressure === 'tight'
      ? '偏紧：降档使用，只派重要任务'
      : pressure === 'unknown'
        ? '未知：先刷新用量'
        : '充足：可正常派发'
  return {
    available: true,
    reason: null,
    kind: (data && data.kind) || 'ok',
    windows,
    pressure,
    suggestion,
    fetchedAt: new Date().toISOString(),
    stale: false,
    source: inst ? { origin: inst.origin, product: inst.product, version: inst.version } : null,
  }
}

function emptyUsage(reason, previous) {
  return {
    available: false,
    reason: reason || '未发现运行中的 Kimi Code 服务（不会自动启动）',
    kind: 'unavailable',
    windows: previous && previous.windows ? previous.windows : [],
    fetchedAt: previous && previous.fetchedAt ? previous.fetchedAt : null,
    stale: Boolean(previous && previous.fetchedAt),
    source: null,
  }
}

/** One read-only attempt against every advertised instance. Never throws. */
export async function fetchUsageOnce({ timeoutMs = 4000 } = {}) {
  const token = readToken()
  if (!token) return emptyUsage('未找到 Kimi Code 服务令牌（Kimi 可能未登录或未运行）')
  const instances = readInstances()
  if (!instances.length) return emptyUsage('未发现运行中的 Kimi Code 服务（不会自动启动）')
  for (const inst of instances) {
    try {
      const res = await fetch(`${inst.origin}/api/v1/oauth/usage`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) continue
      const json = await res.json().catch(() => null)
      if (!json || json.code !== 0 || !json.data) continue
      const usage = normalizeUsagePayload(json.data, inst)
      // Account label is optional; quota is already useful without it.
      try {
        const info = await fetch(`${inst.origin}/api/v1/oauth/userinfo`, {
          headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (info.ok) {
          const body = await info.json().catch(() => null)
          const user = body && body.code === 0 && body.data ? body.data.userInfo : null
          if (user) {
            usage.account = {
              nickname: user.nickname || '',
              levelName: user.userLevelName || '',
              region: user.region || '',
            }
          }
        }
      } catch {
        /* account label is best-effort */
      }
      return usage
    } catch {
      /* try the next instance */
    }
  }
  return emptyUsage('Kimi Code 服务实例无响应（可能已退出，或令牌已变化）')
}

/**
 * Read-only KAP login probe for the self-check panel. It answers only whether the local
 * loopback instance accepted the stored server token for `oauth/userinfo`; it never spawns
 * `kimi web`, never returns the token and never claims ACP login from a KAP success.
 */
export async function fetchKapLogin({ timeoutMs = 3000 } = {}) {
  const token = readToken()
  if (!token) {
    return { available: false, reason: '未找到 Kimi Code 服务令牌（Kimi 可能未登录或未运行）', account: null }
  }
  const instances = readInstances()
  if (!instances.length) {
    return { available: false, reason: '未发现运行中的 Kimi Code 服务（不会自动启动）', account: null }
  }
  let reachable = false
  for (const inst of instances) {
    try {
      const res = await fetch(`${inst.origin}/api/v1/oauth/userinfo`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) continue
      reachable = true
      const body = await res.json().catch(() => null)
      const user = body && body.code === 0 && body.data ? body.data.userInfo : null
      if (user) {
        return {
          available: true,
          reason: null,
          account: {
            nickname: user.nickname || '',
            levelName: user.userLevelName || '',
            region: user.region || '',
          },
          source: { origin: inst.origin, product: inst.product, version: inst.version },
        }
      }
    } catch {
      /* try the next instance */
    }
  }
  return {
    available: false,
    reason: reachable
      ? 'KAP 服务可达但未返回账号信息（登录未验证）'
      : 'Kimi Code 服务实例无响应（可能已退出，或令牌已变化）',
    account: null,
  }
}

/** Polling wrapper owned by the manager; emits `onUpdate(snapshot)` when the value changes. */
export class UsageService {
  constructor({ pollSeconds = 120, onUpdate = () => {} } = {}) {
    this.pollSeconds = pollSeconds
    this.onUpdate = onUpdate
    this.snapshot = emptyUsage('尚未读取')
    this.timer = null
    this.inflight = null
    this.stopped = false
  }

  start() {
    this.stopped = false
    // pollSeconds <= 0 explicitly disables automatic polling (and the startup query); manual
    // refresh via the panel (`/usage?refresh=1`) keeps working.
    if (this.pollSeconds > 0) this.schedule(300)
  }

  schedule(delayMs) {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    const delay = delayMs !== undefined ? delayMs : Math.max(0, this.pollSeconds * 1000)
    if (this.pollSeconds <= 0 && delayMs === undefined) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.refresh()
        .catch(() => {})
        .finally(() => this.schedule())
    }, Math.max(0, delay))
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  async refresh() {
    if (this.inflight) return this.inflight
    this.inflight = (async () => {
      const next = await fetchUsageOnce()
      if (!next.available && this.snapshot.available) {
        // keep last successful payload marked stale so the panel can say "last known"
        this.snapshot = emptyUsage(next.reason, this.snapshot)
      } else if (!next.available && this.snapshot.fetchedAt && this.snapshot.reason === next.reason) {
        this.snapshot = { ...this.snapshot, reason: next.reason }
      } else {
        this.snapshot = next
      }
      this.onUpdate(this.snapshot)
      return this.snapshot
    })()
    try {
      return await this.inflight
    } finally {
      this.inflight = null
    }
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
