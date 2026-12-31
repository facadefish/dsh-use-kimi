/**
 * lib/kap.js — minimal read-only Kimi Agent Protocol (KAP) client for opt-in session import.
 *
 * This module exists only for the v0.5 "KAP cross-end continuation" feature. It deliberately
 * does NOT start `kimi web`, does NOT subscribe to events, and does NOT touch the KAP prompt
 * API: importing a conversation is a read of the local Kimi host, after which the imported
 * thread continues through ACP `session/load` (so the ACP session owns any further turns).
 *
 * The token stays inside the host process and is never sent to the browser or model.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Resolve dynamically so KIMI_CODE_HOME matches the account used by the ACP child. */
export function kimiHome() {
  return process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code')
}

export function tokenPath() {
  return path.join(kimiHome(), 'server.token')
}

export function instancesDir() {
  return path.join(kimiHome(), 'server', 'instances')
}

export class KapError extends Error {
  constructor(message, { code = 0, status = 0, path: reqPath = '' } = {}) {
    super(message)
    this.name = 'KapError'
    this.code = code
    this.status = status
    this.path = reqPath
  }
}

export function readToken() {
  try {
    const token = fs.readFileSync(tokenPath(), 'utf8').trim()
    return token || null
  } catch {
    return null
  }
}

/**
 * Enumerate advertised local instances, newest first. Only loopback hosts are accepted:
 * importing a conversation must never talk to a remote service by accident.
 */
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
    const port = Number(raw && raw.port)
    if (!port) continue
    const host = String((raw && raw.host) || '127.0.0.1')
    if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') continue
    out.push({
      serverId: String((raw && raw.server_id) || name.replace(/\.json$/, '')),
      origin: `http://${host === '::1' ? '[::1]' : host}:${port}`,
      host,
      port,
      product: String((raw && raw.product) || ''),
      version: String((raw && raw.host_version) || ''),
      startedAt: Number((raw && raw.started_at) || 0),
      token,
    })
  }
  out.sort((a, b) => b.startedAt - a.startedAt)
  return out
}

/** A stale instance file must never be trusted: verify with an authenticated KAP request. */
export async function discover({ timeoutMs = 2500 } = {}) {
  for (const inst of readInstances()) {
    try {
      const res = await fetch(`${inst.origin}/api/v1/kap.md`, {
        headers: { authorization: `Bearer ${inst.token}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      // eslint-disable-next-line no-await-in-loop
      if (res.status === 200) return inst
    } catch {
      /* try next instance */
    }
  }
  return null
}

export class KapApi {
  constructor(inst) {
    this.inst = inst
    this.origin = inst.origin
    this.token = inst.token
  }

  async request(reqPath, { method = 'GET', timeoutMs = 20000 } = {}) {
    let res
    try {
      res = await fetch(`${this.origin}${reqPath}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      throw new KapError(`KAP ${method} ${reqPath} 请求失败：${err && err.message ? err.message : err}`, {
        code: -1,
        path: reqPath,
      })
    }
    let json = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    if (!json || typeof json !== 'object') {
      throw new KapError(`KAP ${method} ${reqPath} 返回非 JSON（HTTP ${res.status}）`, {
        status: res.status,
        path: reqPath,
      })
    }
    if (json.code !== 0) {
      throw new KapError(`KAP ${method} ${reqPath} → code=${json.code} ${json.msg || ''}`, {
        code: Number(json.code) || 0,
        status: res.status,
        path: reqPath,
      })
    }
    return json.data
  }

  async listSessions(limit = 50) {
    const size = Math.max(1, Math.min(100, Number(limit) || 50))
    const data = await this.request(`/api/v1/sessions?page_size=${size}&archived=false&sort=updated_at_desc`)
    const items = data && Array.isArray(data.items) ? data.items : []
    return items.map((it) => ({
      id: String(it.id || ''),
      title: String(it.title || ''),
      cwd: String(it.cwd || it.workspace_root || ''),
      workspaceId: String(it.workspace_id || ''),
      createdAt: String(it.created_at || ''),
      updatedAt: String(it.updated_at || ''),
      activity: String(it.activity || ''),
      lastTurnOutcome: String(it.last_turn_outcome || ''),
    })).filter((it) => it.id)
  }

  async getSession(sessionId) {
    const data = await this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}`)
    const it = data && data.session ? data.session : data
    if (!it || !it.id) throw new KapError('KAP 会话不存在或已删除', { status: 404 })
    return {
      id: String(it.id),
      title: String(it.title || ''),
      cwd: String(it.cwd || it.workspace_root || ''),
      updatedAt: String(it.updated_at || ''),
    }
  }
}
