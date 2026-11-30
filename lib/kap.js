/**
 * lib/kap.js — Kimi Agent Protocol (KAP) transport for the local Kimi Code service.
 *
 * Responsibilities, and deliberately nothing else:
 *   1. discovery  — read ~/.kimi-code/server.token + server/instances/*.json, verify with a
 *      real request (a stale instance file must never be trusted), and optionally start a
 *      persistent `kimi web` daemon when nothing answers.
 *   2. REST       — one thin `request()` that unwraps the `{code,msg,data,request_id}`
 *      envelope and turns `code !== 0` into a typed KapError carrying the protocol code.
 *   3. binary     — resolve the `kimi` executable (PATH fallback included).
 *
 * Everything stateful (reconnect policy, subscriptions, caching) lives in hub.js.
 *
 * Windows notes baked in here:
 *   - the daemon must be spawned detached with stdio ignored; the CLI does not exit on its own
 *   - `process.exit()` is never used anywhere in this package (undici keeps sockets alive and
 *     libuv asserts on Windows); we only set exit codes in the .scratch probes
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

export const KIMI_HOME = path.join(os.homedir(), '.kimi-code')
export const TOKEN_PATH = path.join(KIMI_HOME, 'server.token')
export const INSTANCES_DIR = path.join(KIMI_HOME, 'server', 'instances')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export class KapError extends Error {
  constructor(message, { code = 0, status = 0, path: reqPath = '' } = {}) {
    super(message)
    this.name = 'KapError'
    this.code = code
    this.status = status
    this.path = reqPath
  }
}

/** Read the bearer token written by the Kimi Code host (43 chars in practice). */
export function readToken() {
  try {
    const token = fs.readFileSync(TOKEN_PATH, 'utf8').trim()
    return token || null
  } catch {
    return null
  }
}

/**
 * Enumerate advertised instances, best candidate first.
 * Ordering: desktop app > CLI, then newest `started_at`.
 * A wildcard bind (0.0.0.0 / ::) is rewritten to loopback because we are local.
 */
export function readInstances() {
  const token = readToken()
  if (!token) return []
  let names = []
  try {
    names = fs.readdirSync(INSTANCES_DIR).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(path.join(INSTANCES_DIR, name), 'utf8'))
    } catch {
      continue
    }
    if (!raw || !raw.port) continue
    let host = String(raw.host || '127.0.0.1')
    if (host === '0.0.0.0' || host === '::' || host === '[::]') host = '127.0.0.1'
    out.push({
      serverId: raw.server_id || name.replace(/\.json$/, ''),
      origin: `http://${host}:${raw.port}`,
      host,
      port: Number(raw.port),
      product: String(raw.product || ''),
      version: String(raw.host_version || ''),
      startedAt: Number(raw.started_at) || 0,
      heartbeatAt: Number(raw.heartbeat_at) || 0,
      pid: Number(raw.pid) || 0,
      token,
      instanceFile: path.join(INSTANCES_DIR, name),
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

/** True when the instance answers an authenticated KAP request. */
export async function probeKap(origin, token, timeoutMs = 2500) {
  try {
    const res = await fetch(`${origin}/api/v1/kap.md`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
    return res.status === 200
  } catch {
    return false
  }
}

/**
 * Cheap liveness check that needs no token: `/api/v1/healthz` answers 200 while
 * the server is up. Used by the hub's health tick to tell "server gone" apart
 * from "socket hiccup", so the panel can flip to 未连接 instead of lying.
 */
export async function probeHealth(origin, timeoutMs = 2500) {
  if (!origin) return false
  try {
    const res = await fetch(`${origin}/api/v1/healthz`, { signal: AbortSignal.timeout(timeoutMs) })
    return res.status === 200
  } catch {
    return false
  }
}

/** Pick the first live instance, or null. */
export async function discover({ timeoutMs = 2500 } = {}) {
  for (const inst of readInstances()) {
    // eslint-disable-next-line no-await-in-loop
    if (await probeKap(inst.origin, inst.token, timeoutMs)) return inst
  }
  return null
}

/** Resolve the kimi executable: configured path > well-known install > PATH name. */
export function resolveBin(configured) {
  if (configured && configured.trim()) return configured.trim()
  const exe = process.platform === 'win32' ? 'kimi.exe' : 'kimi'
  const local = path.join(KIMI_HOME, 'bin', exe)
  try {
    fs.accessSync(local, fs.constants.X_OK)
    return local
  } catch {
    return 'kimi'
  }
}

/**
 * Start the persistent host: `kimi web --host 127.0.0.1 --port 0 --no-open --log-level error`.
 * `--port 0` lets the OS choose; the chosen port is only discoverable through the instances
 * directory, which is exactly why we poll discovery instead of parsing stdout.
 * Never use `kimi web --json` here: that mode keeps the token in memory and writes no
 * token / instance files, so no other process could ever attach to it.
 */
export function spawnServer(binPath) {
  const bin = resolveBin(binPath)
  const child = spawn(
    bin,
    ['web', '--host', '127.0.0.1', '--port', '0', '--no-open', '--log-level', 'error'],
    { detached: true, stdio: 'ignore', windowsHide: true, env: process.env },
  )
  // A missing binary must not take down the host process: swallow and let discovery fail.
  child.once('error', () => {})
  try {
    child.unref()
  } catch {
    /* ignore */
  }
  return child.pid || 0
}

/**
 * Discover, and if nothing is listening and auto-start is allowed, spawn the daemon and poll.
 * @returns {{inst: object|null, spawned: boolean, waitedMs: number}}
 */
export async function discoverOrStart({
  autoStart = false,
  binPath = '',
  deadlineMs = 25000,
  onSpawn = null,
} = {}) {
  let inst = await discover()
  if (inst) return { inst, spawned: false, waitedMs: 0 }
  if (!autoStart) return { inst: null, spawned: false, waitedMs: 0 }
  let pid = 0
  try {
    pid = spawnServer(binPath)
  } catch {
    return { inst: null, spawned: false, waitedMs: 0 }
  }
  if (onSpawn) {
    try {
      onSpawn(pid)
    } catch {
      /* ignore */
    }
  }
  const t0 = Date.now()
  while (Date.now() - t0 < deadlineMs) {
    await sleep(500)
    // eslint-disable-next-line no-await-in-loop
    inst = await discover({ timeoutMs: 1500 })
    if (inst) return { inst, spawned: true, waitedMs: Date.now() - t0 }
  }
  return { inst: null, spawned: true, waitedMs: Date.now() - t0 }
}

/** Thin authenticated REST client bound to one discovered instance. */
export class KapApi {
  constructor(inst) {
    this.inst = inst
    this.origin = inst.origin
    this.token = inst.token
  }

  /**
   * @param {string} reqPath  path beginning with /api/v1
   * @param {{method?:string, body?:any, timeoutMs?:number, raw?:boolean}} [opts]
   */
  async request(reqPath, opts = {}) {
    const { method = 'GET', body, timeoutMs = 20000, raw = false } = opts
    const headers = { authorization: `Bearer ${this.token}`, accept: 'application/json' }
    let payload
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    let res
    try {
      res = await fetch(`${this.origin}${reqPath}`, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new KapError(`KAP ${method} ${reqPath} failed: ${err && err.message ? err.message : err}`, {
        code: -1,
        path: reqPath,
      })
    }

    if (raw) {
      const text = await res.text()
      if (!res.ok) {
        throw new KapError(`KAP ${method} ${reqPath} -> HTTP ${res.status}`, {
          status: res.status,
          path: reqPath,
        })
      }
      return text
    }

    let json = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    if (!json || typeof json !== 'object') {
      throw new KapError(`KAP ${method} ${reqPath} -> HTTP ${res.status} (non-JSON body)`, {
        status: res.status,
        path: reqPath,
      })
    }
    if (json.code !== 0) {
      throw new KapError(`KAP ${method} ${reqPath} -> code=${json.code} msg=${json.msg || ''}`, {
        code: Number(json.code) || 0,
        status: res.status,
        path: reqPath,
      })
    }
    return json.data
  }

  /** Convenience wrappers; keeping URL building in one place avoids half-encoded session ids. */
  get(p, opts) {
    return this.request(p, { ...opts, method: 'GET' })
  }
  post(p, body, opts) {
    return this.request(p, { ...opts, method: 'POST', body })
  }
}

export const enc = encodeURIComponent