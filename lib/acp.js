/**
 * lib/acp.js — minimal ACP (Agent Client Protocol) client over `kimi acp` stdio.
 *
 * Why hand-rolled? The bundle is installed by users with zero npm dependencies; the ACP
 * wire format we need is newline-delimited JSON-RPC 2.0 plus a handful of methods, so a
 * small client removes any risk of module resolution failure and lets us control process
 * lifecycle precisely on Windows.
 *
 * What this class owns and what it does NOT:
 *   - It owns exactly one `kimi acp` child process, its pending requests, and the reverse
 *     RPC replies the agent waits on (`session/request_permission`).
 *   - It does NOT own task/thread state, approval UI, or storage — those live in manager.js
 *     and threads.js; callers receive raw `session/update` payloads and permission requests.
 *   - Reverse RPC methods we intentionally do not implement (fs/*, terminal/*, elicitation,
 *     steering) are answered with JSON-RPC -32601 so Kimi never hangs waiting on a reply.
 *     Client capabilities therefore declare fs=false/terminal=false: Kimi performs file and
 *     shell work itself and asks for permission when its rules require it.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export class AcpError extends Error {
  constructor(message, code, data) {
    super(message)
    this.name = 'AcpError'
    this.code = code
    this.data = data
  }
}

/** Locate the kimi executable. Explicit settings win, then env, then
 *  KIMI_CODE_HOME/bin (or ~/.kimi-code/bin), then `kimi` on PATH. */
export function resolveKimiBin(configured) {
  const raw = String(configured || process.env.KIMI_ACP_BIN || 'kimi').trim() || 'kimi'
  if (raw.includes('/') || raw.includes('\\') || path.isAbsolute(raw)) return raw
  if (configured || process.env.KIMI_ACP_BIN) return raw
  const home = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code')
  for (const name of ['kimi.exe', 'kimi', 'kimi.cmd', 'kimi.bat']) {
    const candidate = path.join(home, 'bin', name)
    if (fs.existsSync(candidate)) return candidate
  }
  return raw
}

/**
 * How to spawn a Kimi executable: .cmd/.bat shims on Windows need cmd.exe /s /c with one
 * extra outer quote pair. Exported so the read-only self-check launches `kimi --version`
 * through exactly the same resolution rules as `kimi acp`.
 */
export function spawnSpec(bin, args, cwd, env) {
  // .cmd/.bat shims cannot be spawned directly on Windows; run them through cmd.exe.
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const inner = [bin, ...args].map((part) => `"${String(part).replace(/"/g, '\\"')}"`).join(' ');
    // cmd /s strips the outermost quote pair, so the whole command needs one extra pair:
    //   cmd /d /s /c ""C:\path\kimi.cmd" "acp""
    return { command: comspec, argv: ['/d', '/s', '/c', '"' + inner + '"'], options: { cwd, env, windowsVerbatimArguments: true } };
  }
  return { command: bin, argv: args, options: { cwd, env } };
}

/**
 * Kill a process tree on Windows. `taskkill /T` only walks the tree while the parent
 * process record still exists; a wrapper shim that spawns a grandchild and exits first
 * leaves the grandchild orphaned. After the normal /T kill, also ask WMI for any process
 * whose ParentProcessId is still our PID and kill each of those trees.
 */
function runQuiet(command, args) {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', windowsHide: true })
      child.on('exit', resolve)
      child.on('error', resolve)
    } catch {
      resolve()
    }
  })
}

async function listWindowsProcesses() {
  const out = await new Promise((resolve) => {
    try {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
      ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      let text = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => { text += chunk })
      child.on('exit', () => resolve(text))
      child.on('error', () => resolve(''))
    } catch {
      resolve('')
    }
  })
  const rows = []
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (m) rows.push({ pid: Number(m[1]), parent: Number(m[2]) })
  }
  return rows
}

/**
 * Every descendant PID of `pid` (including `pid` itself when it is still present), found by
 * walking ParentProcessId links. `seeds` lets callers pass PIDs captured earlier: on Windows a
 * grandchild keeps its parent's PID even after that parent exits, so remembering intermediate
 * PIDs before closing stdin is what makes an orphaned grandchild reachable.
 */
export async function collectProcessTree(pid, seeds = []) {
  if (process.platform !== 'win32' || !pid) return []
  const rows = await listWindowsProcesses()
  const byParent = new Map()
  const present = new Set()
  for (const row of rows) {
    present.add(row.pid)
    if (!byParent.has(row.parent)) byParent.set(row.parent, [])
    byParent.get(row.parent).push(row.pid)
  }
  const roots = [Number(pid), ...seeds.map(Number)].filter((n) => Number.isInteger(n) && n > 0)
  const seen = new Set()
  const queue = []
  for (const root of roots) {
    if (!seen.has(root)) {
      seen.add(root)
      queue.push(root)
    }
  }
  while (queue.length) {
    const cur = queue.shift()
    for (const child of byParent.get(cur) || []) {
      if (!seen.has(child)) {
        seen.add(child)
        queue.push(child)
      }
    }
  }
  // Return the root only when it is still alive; seeds that already exited are returned too so
  // their lingering children (linked above) are handled by the caller's kill loop.
  return [...seen].filter((n) => present.has(n) || roots.includes(n))
}

export async function sweepProcessTree(pid, knownPids = []) {
  if (process.platform !== 'win32' || !pid) return
  const tree = await collectProcessTree(pid, knownPids)
  // Kill the root first with /T (fast path for a live tree), then every remembered descendant
  // that survived because an intermediate parent exited before taskkill reached it.
  await runQuiet('taskkill', ['/pid', String(pid), '/T', '/F'])
  for (const target of tree) {
    if (Number(target) === Number(pid)) continue
    await runQuiet('taskkill', ['/pid', String(target), '/T', '/F'])
  }
}

export class AcpClient {
  /**
   * @param {object} options
   * @param {string} [options.bin] kimi executable path/name
   * @param {string} options.cwd working directory for the child process
   * @param {object} [options.env] extra env (merged with process.env)
   * @param {(params: object) => void} [options.onUpdate] session/update params
   * @param {(params: object, rpcId: number) => Promise<{outcome: object}>} [options.onPermission]
   * @param {(info: {code: number|null, signal: string|null, expected: boolean}) => void} [options.onExit]
   * @param {(line: string) => void} [options.onStderr]
   */
  constructor(options = {}) {
    this.bin = resolveKimiBin(options.bin)
    this.cwd = options.cwd || os.homedir()
    this.extraEnv = options.env || {}
    this.onUpdate = options.onUpdate || (() => {})
    this.onPermission = options.onPermission || (async () => ({ outcome: { outcome: 'cancelled' } }))
    this.onExit = options.onExit || (() => {})
    this.onStderr = options.onStderr || (() => {})
    this.clientInfo = options.clientInfo || { name: 'dsh-use-kimi', version: '0.5.0' }
    this.log = options.log || (() => {})
    this.initTimeoutMs = Number(options.initTimeoutMs) > 0 ? Number(options.initTimeoutMs) : 30_000

    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.buffer = ''
    this.stderrTail = []
    this.started = false
    this.stopping = false
    this.exited = false
    this.initResult = null
    this.sessions = new Set()
  }

  get pid() {
    return this._pid !== undefined ? this._pid : (this.child ? this.child.pid : undefined)
  }

  /** Spawn `kimi acp` and perform the initialize handshake. */
  async start() {
    if (this.started) return this
    this.started = true
    this.stopping = false
    this.exited = false
    const spec = spawnSpec(this.bin, ['acp'], this.cwd, { ...process.env, ...this.extraEnv })
    this.log('acp spawn', spec.command, spec.argv.join(' '), 'cwd=', this.cwd)
    const child = spawn(spec.command, spec.argv, {
      ...spec.options,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this._pid = child.pid || null

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => this.#onStdout(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      const text = String(chunk)
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        this.stderrTail.push(trimmed)
        if (this.stderrTail.length > 40) this.stderrTail.shift()
        this.onStderr(trimmed)
      }
    })
    child.on('error', (err) => this.#onProcessError(err))
    child.on('exit', (code, signal) => this.#onProcessExit(code, signal))
    child.stdin.on('error', () => {
      /* EPIPE when the child dies mid-write; surfaced by the exit handler */
    })

    try {
      const init = await this.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: this.clientInfo,
        },
        this.initTimeoutMs,
      )
      this.initResult = init
      return this
    } catch (err) {
      // A failed handshake must not leave an unreferenced `kimi acp` child behind:
      // the manager drops its client reference on error, so stop here while we still own it.
      try { await this.stop('初始化失败') } catch { /* ignore */ }
      throw err
    }
  }

  #onProcessError(err) {
    const error = err instanceof AcpError ? err : new AcpError(`无法启动 kimi acp：${err.message}`, 'spawn_failed')
    this.#rejectAll(error)
    if (!this.exited) {
      this.exited = true
      this.onExit({ code: null, signal: null, expected: this.stopping, error })
    }
  }

  #onProcessExit(code, signal) {
    if (this.exited || this.stopping) {
      // `stop()` already settled pending promises with a descriptive error.
      this.exited = true
      return
    }
    this.exited = true
    const tail = this.stderrTail.slice(-5).join(' | ')
    const error = new AcpError(
      `kimi acp 已退出（${signal ? `signal ${signal}` : `code ${code}`}）${tail ? `：${tail}` : ''}`,
      'process_exit',
    )
    this.#rejectAll(error)
    this.onExit({ code, signal, expected: false, error })
  }

  #rejectAll(error) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  #onStdout(chunk) {
    this.buffer += chunk
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        this.log('acp non-json stdout line', line.slice(0, 120))
        continue
      }
      this.#handleMessage(message)
    }
  }

  #handleMessage(message) {
    if (!message || typeof message !== 'object') return
    const { id, method, params } = message
    // Response to one of our requests.
    if (id !== undefined && method === undefined) {
      const entry = this.pending.get(id)
      if (!entry) return
      this.pending.delete(id)
      clearTimeout(entry.timer)
      if (message.error) {
        const err = message.error
        entry.reject(
          new AcpError(
            `${entry.method}: ${err.message || 'JSON-RPC error'}${err.data ? ` (${typeof err.data === 'string' ? err.data : JSON.stringify(err.data)})` : ''}`,
            err.code,
            err.data,
          ),
        )
      } else {
        entry.resolve(message.result)
      }
      return
    }
    // Request from the agent (reverse RPC) — must always be answered exactly once.
    if (id !== undefined && method !== undefined) {
      this.#handleAgentRequest(id, method, params || {})
      return
    }
    // Notification from the agent.
    if (method === 'session/update') {
      this.onUpdate(params || {})
    } else {
      this.log('acp notification', method, JSON.stringify(params || {}).slice(0, 200))
    }
  }

  #write(payload) {
    if (!this.child || this.exited || !this.child.stdin.writable) {
      throw new AcpError('kimi acp 进程不可写', 'not_running')
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  #handleAgentRequest(rpcId, method, params) {
    if (method === 'session/request_permission') {
      Promise.resolve()
        .then(() => this.onPermission(params, rpcId))
        .then(
          (outcome) => {
            try {
              this.#write({ jsonrpc: '2.0', id: rpcId, result: outcome || { outcome: { outcome: 'cancelled' } } })
            } catch {
              /* process gone */
            }
          },
          () => {
            try {
              this.#write({ jsonrpc: '2.0', id: rpcId, result: { outcome: { outcome: 'cancelled' } } })
            } catch {
              /* ignore */
            }
          },
        )
      return
    }
    // Deliberately unimplemented capabilities: answer so the agent can fall back.
    try {
      this.#write({
        jsonrpc: '2.0',
        id: rpcId,
        error: { code: -32601, message: `dsh-use-kimi: ${method} is not implemented by this client` },
      })
    } catch {
      /* ignore */
    }
  }

  request(method, params, timeoutMs = 60_000) {
    return new Promise((resolve, reject) => {
      if (this.exited && method !== 'initialize') {
        reject(new AcpError('kimi acp 进程已退出', 'not_running'))
        return
      }
      const id = this.nextId++
      const entry = { resolve, reject, method, timer: null }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (this.pending.delete(id)) {
            reject(new AcpError(`${method} 超时（${Math.round(timeoutMs / 1000)}s）`, 'timeout'))
          }
        }, timeoutMs)
        if (typeof entry.timer.unref === 'function') entry.timer.unref()
      }
      this.pending.set(id, entry)
      try {
        this.#write({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(entry.timer)
        reject(err)
      }
    })
  }

  notify(method, params) {
    this.#write({ jsonrpc: '2.0', method, params })
  }

  async newSession(cwd) {
    const result = await this.request('session/new', { cwd, mcpServers: [] }, 30_000)
    if (result && result.sessionId) this.sessions.add(result.sessionId)
    return result
  }

  async resumeSession(sessionId, cwd) {
    const result = await this.request('session/resume', { sessionId, cwd, mcpServers: [] }, 30_000)
    this.sessions.add(sessionId)
    return result || { sessionId }
  }

  async loadSession(sessionId, cwd) {
    const result = await this.request('session/load', { sessionId, cwd, mcpServers: [] }, 60_000)
    this.sessions.add(sessionId)
    return result || { sessionId }
  }

  /** Long-running: resolves when the turn ends, rejects only on transport/RPC error. */
  prompt(sessionId, text) {
    return this.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 0)
  }

  cancel(sessionId) {
    this.notify('session/cancel', { sessionId })
  }

  async setMode(sessionId, modeId) {
    return this.request('session/set_mode', { sessionId, modeId }, 30_000)
  }

  async setConfigOption(sessionId, configId, value) {
    return this.request('session/set_config_option', { sessionId, configId, value }, 30_000)
  }

  async closeSession(sessionId) {
    try {
      await this.request('session/close', { sessionId }, 5_000)
    } catch {
      /* closing is best-effort */
    }
    this.sessions.delete(sessionId)
  }

  stderrSummary() {
    return this.stderrTail.slice(-5).join(' | ')
  }

  /** Stop the child process and fail any in-flight calls. */
  async stop(reason = '进程已关闭') {
    if (this.stopping) return
    this.stopping = true
    const child = this.child
    const pid = this.pid || (child && child.pid)
    // A bad/killed ACP child can exit before its descendants do. Even when the direct child is
    // already gone, still sweep the recorded PID's process tree once; otherwise a wrapper that
    // spawns a grandchild and exits would leak that grandchild forever.
    if (this.exited) {
      if (process.platform === 'win32' && pid && !this.treeSwept) {
        this.treeSwept = true
        await sweepProcessTree(pid)
      }
      this.exited = true
      return
    }
    const error = new AcpError(reason, 'stopped')
    // Any permission request still pending is answered cancelled before exiting, so a
    // graceful shutdown never leaves Kimi waiting on a dead reply.
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    if (!child) {
      this.exited = true
      return
    }
    // Remember the current tree before closing stdin: on Windows a grandchild keeps the PID of
    // its parent in ParentProcessId even after that parent exits, so a process spawned during
    // shutdown can only be linked back through a parent PID we captured beforehand.
    let knownPids = []
    if (process.platform === 'win32' && pid) {
      try {
        knownPids = await collectProcessTree(pid)
      } catch {
        knownPids = []
      }
    }
    try {
      child.stdin.end()
    } catch {
      /* ignore */
    }
    const waitExit = (ms) =>
      new Promise((resolve) => {
        if (this.exited) return resolve(true)
        const timer = setTimeout(() => resolve(false), ms)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve(true)
        })
      })
    let exited = await waitExit(600)
    if (process.platform === 'win32' && pid && !this.treeSwept) {
      // Always sweep on Windows: the direct child can exit inside the 600 ms window while
      // its grandchildren are still alive (a taskkill /T on an exited parent misses them).
      this.treeSwept = true
      await sweepProcessTree(pid, knownPids)
      await waitExit(800)
    } else if (!exited) {
      // Some ACP servers keep the process alive waiting for stdin close; force terminate.
      {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
        exited = await waitExit(800)
        if (!exited && pid) {
          try {
            process.kill(-pid, 'SIGKILL')
          } catch {
            /* ignore */
          }
        }
      }
    }
    this.exited = true
  }
}

/** Convenience: does an executable exist (absolute path or resolvable on PATH)? */
export function binExists(bin) {
  if (!bin) return false
  if (path.isAbsolute(bin) || bin.includes('/') || bin.includes('\\')) return fs.existsSync(bin)
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : ['']
  const dirs = (process.env.PATH || '').split(path.delimiter)
  for (const dir of dirs) {
    for (const ext of exts) {
      if (fs.existsSync(path.join(dir, bin + ext))) return true
    }
  }
  return false
}
