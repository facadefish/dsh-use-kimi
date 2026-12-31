/**
 * tests/fake-kimi.mjs — a minimal ACP (Agent Client Protocol) server over stdio, used only by
 * our tests. It mirrors the parts of `kimi acp` that lib/manager.js relies on so the full
 * host flow (spawn -> initialize -> session/new -> mode read-back -> prompt -> permission ->
 * cancel -> resume) can be exercised without touching the real Kimi account or quota.
 *
 * Env switches:
 *   FAKE_NO_MODE_OPTION=1  -> session/new/config options omit the `mode` option
 *   FAKE_MODE_LIE=1        -> set_config_option reports the old mode in the read-back
 *   FAKE_THINKING_LIE=1    -> set_config_option accepts thinking but reports the old value
 *   FAKE_NO_RESUME=1       -> session/resume and session/load fail
 *   FAKE_NO_INIT=1         -> never answer `initialize` (handshake timeout test)
 *   FAKE_INIT_ERROR_DATA=1 -> answer initialize with an error carrying token-like data
 *   FAKE_SPAWN_CHILD=1     -> spawn a grandchild, write its PID, then exit (process-tree test)
 *   FAKE_LOG=<file>        -> append every incoming JSON-RPC method name (one per line)
 */
import readline from 'node:readline'
import fs from 'node:fs'
import { spawn } from 'node:child_process'

const env = process.env

// The self-check runs `<kimi> --version` (read-only). Keep the fake executable usable for
// both the version probe and the ACP server role.
if (process.argv.includes('--version')) {
  if (env.FAKE_VERSION_JSON_TOKEN === '1') {
    process.stderr.write('{"access_token":"tok-json-leak"}\n')
    process.exit(1)
  }
  process.stdout.write('kimi 0.0.0-fake (dsh-use-kimi test fake)\n')
  process.exit(0)
}

if (env.FAKE_PID_FILE) {
  try { fs.writeFileSync(env.FAKE_PID_FILE, String(process.pid)) } catch { /* ignore */ }
}
if (env.FAKE_SPAWN_CHILD === '1') {
  try {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', 'ping -n 60 127.0.0.1'], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    if (env.FAKE_CHILD_PID_FILE) fs.writeFileSync(env.FAKE_CHILD_PID_FILE, String(child.pid))
  } catch { /* ignore */ }
  setTimeout(() => process.exit(1), 120)
}
const sessions = new Map()
let nextSession = 1
let nextReq = 1
const pendingReverse = new Map()
let currentPrompt = null

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => {
  // Simulate a Kimi-like wrapper that leaves a grandchild behind right before exiting.
  if (env.FAKE_STOP_SPAWN_CHILD === '1') {
    try {
      const child = spawn('cmd.exe', ['/d', '/s', '/c', 'ping -n 1234 127.0.0.63'], { detached: true, stdio: 'ignore', windowsHide: true })
      child.unref()
      if (env.FAKE_CHILD_PID_FILE) fs.writeFileSync(env.FAKE_CHILD_PID_FILE, String(child.pid))
    } catch { /* ignore */ }
  }
})
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (env.FAKE_LOG && msg.method) {
    try { fs.appendFileSync(env.FAKE_LOG, msg.method + '\n') } catch { /* ignore */ }
  }
  if (msg.id !== undefined && msg.method === undefined) {
    const entry = pendingReverse.get(msg.id)
    if (entry) {
      pendingReverse.delete(msg.id)
      entry.resolve(msg.error ? { error: msg.error } : msg.result)
    }
    return
  }
  if (msg.method === undefined) return
  if (msg.id === undefined) {
    handleNotification(msg.method, msg.params || {})
    return
  }
  handleRequest(msg.id, msg.method, msg.params || {}).then(
    (result) => send({ jsonrpc: '2.0', id: msg.id, result }),
    (err) => send({ jsonrpc: '2.0', id: msg.id, error: { code: err.code || -32000, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } }),
  )
})

function send(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
  } catch {
    /* ignore */
  }
}

function notify(method, params) {
  send({ jsonrpc: '2.0', method, params })
}

function reverseRequest(method, params) {
  const id = `srv-${nextReq++}`
  return new Promise((resolve) => {
    pendingReverse.set(id, { resolve })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

function configOptions(s) {
  const opts = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: s.model,
      options: [
        { value: 'k3.2-flash', name: 'K3.2 Flash' },
        { value: 'k3.1-pro', name: 'K3.1 Pro' },
      ],
    },
    {
      id: 'thinking',
      name: 'Thinking',
      category: 'thought_level',
      currentValue: s.thinking,
      options: [
        { value: 'low', name: 'low' },
        { value: 'high', name: 'high' },
        { value: 'max', name: 'max' },
      ],
    },
  ]
  if (env.FAKE_NO_MODE_OPTION !== '1') {
    opts.push({
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      currentValue: s.mode,
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
        { value: 'auto', name: 'Auto' },
        { value: 'yolo', name: 'YOLO' },
      ],
    })
  }
  return opts
}

function modes(s) {
  return {
    currentModeId: s.mode,
    availableModes: [
      { id: 'default', name: 'Default' },
      { id: 'plan', name: 'Plan' },
      { id: 'auto', name: 'Auto' },
      { id: 'yolo', name: 'YOLO' },
    ],
  }
}

function err(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

async function handleRequest(id, method, params) {
  switch (method) {
    case 'initialize':
      if (env.FAKE_NO_INIT === '1') return new Promise(() => {})
      if (env.FAKE_INIT_ERROR_DATA === '1') {
        const e = err(-32000, 'initialize failed: Authorization: Bearer fake-init-token')
        e.data = { access_token: 'fake-init-access-token', detail: 'server_token=fake-init-server-token' }
        throw e
      }
      if (env.FAKE_INIT_JSON_ONLY === '1') {
        const e = err(-32001, 'initialize failed')
        e.data = { access_token: 'tok-acp-json-leak', detail: 'server_token={{SECRET_6sy2s7us}}' }
        throw e
      }
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
        agentInfo: { name: 'fake-kimi', version: '0.0.1' },
      }
    case 'session/new': {
      const sid = `fake-${process.pid}-${nextSession++}`
      const s = { sid, cwd: params.cwd, mode: 'auto', model: 'k3.2-flash', thinking: 'high', flaked: false, promptCount: 0 }
      sessions.set(sid, s)
      return { sessionId: sid, modes: modes(s), configOptions: configOptions(s) }
    }
    case 'session/resume':
    case 'session/load': {
      if (env.FAKE_NO_RESUME === '1') throw err(-32603, 'resume not supported by fake server')
      if (method === 'session/load' && env.FAKE_LOAD_DELAY_MS) await new Promise((r) => setTimeout(r, Math.max(0, Number(env.FAKE_LOAD_DELAY_MS) || 0)))
      let s = sessions.get(params.sessionId)
      if (!s) {
        s = { sid: params.sessionId, cwd: params.cwd, mode: 'auto', model: 'k3.2-flash', thinking: 'high', flaked: false, promptCount: 0 }
        sessions.set(params.sessionId, s)
      }
      if (method === 'session/load' && env.FAKE_LOAD_REPLAY !== '0') {
        if (env.FAKE_LOAD_BIG_MESSAGE_ID === '1') {
          notify('session/update', {
            sessionId: s.sid,
            update: { sessionUpdate: 'agent_message_chunk', messageId: 'm'.repeat(250000), content: { type: 'text', text: '长 ID 回放' } },
          })
        }
        if (env.FAKE_LOAD_MESSAGE_ID_FLOOD === '1') {
          for (let i = 0; i < 600; i += 1) {
            notify('session/update', {
              sessionId: s.sid,
              update: { sessionUpdate: 'agent_message_chunk', messageId: `id-${String(i).padStart(4, '0')}-${'q'.repeat(190)}`, content: { type: 'text', text: 'v'.repeat(300) } },
            })
          }
        }
        if (env.FAKE_LOAD_BIG_REPLAY === '1') {
          notify('session/update', {
            sessionId: s.sid,
            update: { sessionUpdate: 'agent_message_chunk', messageId: 'big-1', content: { type: 'text', text: 'x'.repeat(180000) } },
          })
          for (let i = 0; i < 30; i += 1) {
            notify('session/update', {
              sessionId: s.sid,
              update: { sessionUpdate: 'agent_message_chunk', messageId: 'big-1', content: { type: 'text', text: 'y'.repeat(5000) } },
            })
          }
          notify('session/update', {
            sessionId: s.sid,
            update: {
              sessionUpdate: 'tool_call', toolCallId: 'big-tool', title: 'T'.repeat(5000),
              kind: 'execute', status: 'completed',
              content: [{ type: 'content', content: { type: 'text', text: 'z'.repeat(180000) } }],
            },
          })
        }
        if (env.FAKE_LOAD_BOUNDARY_REPLAY === '1') {
          // 400 maximal tool rows: each item stays within its own field caps but the
          // serialized list lands just past the 200000-byte payload cap (metadata included).
          for (let i = 0; i < 400; i += 1) {
            const n = String(i).padStart(3, '0')
            notify('session/update', {
              sessionId: s.sid,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: `${n}${'i'.repeat(197)}`,
                title: `${n}${'t'.repeat(197)}`,
                kind: 'execute'.padEnd(64, 'k'),
                status: 'completed'.padEnd(32, 's'),
              },
            })
          }
        }
        notify('session/update', {
          sessionId: s.sid,
          update: { sessionUpdate: 'user_message_chunk', messageId: 'replay-m1', content: { type: 'text', text: 'KAP 里的旧问题' } },
        })
        notify('session/update', {
          sessionId: s.sid,
          update: { sessionUpdate: 'agent_message_chunk', messageId: 'replay-m2', content: { type: 'text', text: 'KAP 里的旧回答' } },
        })
        notify('session/update', {
          sessionId: s.sid,
          update: { sessionUpdate: 'tool_call', toolCallId: 'replay-tool-1', title: 'Replayed tool', kind: 'execute', status: 'completed' },
        })
      }
      return { configOptions: configOptions(s), modes: modes(s) }
    }
    case 'session/set_mode': {
      const s = sessions.get(params.sessionId)
      if (!s) throw err(-32602, 'unknown session')
      if (env.FAKE_MODE_LIE !== '1') {
        s.mode = params.modeId
        notify('session/update', {
          sessionId: s.sid,
          update: { sessionUpdate: 'current_mode_update', currentModeId: s.mode },
        })
      }
      return {}
    }
    case 'session/set_config_option': {
      const s = sessions.get(params.sessionId)
      if (!s) throw err(-32602, 'unknown session')
      if (params.configId === 'mode') {
        if (env.FAKE_MODE_LIE === '1') {
          // Pretend the change was accepted but keep reporting the old mode.
        } else {
          s.mode = params.value
          notify('session/update', {
            sessionId: s.sid,
            update: { sessionUpdate: 'current_mode_update', currentModeId: s.mode },
          })
        }
      } else if (params.configId === 'model') {
        s[params.configId] = params.value
      } else if (params.configId === 'thinking') {
        if (env.FAKE_THINKING_LIE !== '1') s.thinking = params.value
      } else {
        throw err(-32602, `unknown config option ${params.configId}`)
      }
      const options = configOptions(s)
      notify('session/update', {
        sessionId: s.sid,
        update: { sessionUpdate: 'config_option_update', configOptions: options },
      })
      return { configOptions: options }
    }
    case 'session/close':
      return {}
    case 'session/prompt':
      return runPrompt(params)
    default:
      throw err(-32601, `method not found: ${method}`)
  }
}

function handleNotification(method, params) {
  if (method === 'session/cancel') {
    const p = currentPrompt
    if (p && p.sid === params.sessionId && !p.done) {
      p.cancelled = true
      p.finish({ stopReason: 'cancelled' })
    }
  }
}

function runPrompt(params) {
  const s = sessions.get(params.sessionId)
  if (!s) return Promise.reject(err(-32602, 'unknown session'))
  const text = Array.isArray(params.prompt)
    ? params.prompt
        .map((p) => (p && typeof p.text === 'string' ? p.text : ''))
        .join('\n')
    : ''
  s.promptCount += 1
  if (text.includes('__FAIL__')) return Promise.reject(err(-32000, 'fake prompt failure'))
  if (text.includes('__FLAKE__') && !s.flaked) {
    s.flaked = true
    return Promise.reject(err(-32000, 'fake transient failure'))
  }
  const chunk = (sessionUpdate, extra) =>
    notify('session/update', { sessionId: s.sid, update: { sessionUpdate, ...extra } })
  return new Promise((resolve) => {
    let done = false
    const p = {
      sid: s.sid,
      closed: false,
      finish(result) {
        if (done) return undefined
        done = true
        p.closed = true
        currentPrompt = null
        resolve(result)
        return undefined
      },
    }
    p.cancelled = false
    currentPrompt = p
    const finish = p.finish
    ;(async () => {
      chunk('agent_thought_chunk', { content: { type: 'text', text: '思考中…' } })
      if (text.includes('__SLOW__')) {
        chunk('agent_message_chunk', { content: { type: 'text', text: '慢任务开始' } })
        await new Promise((r) => setTimeout(r, 200))
        if (!p.closed) {
          chunk('agent_message_chunk', { content: { type: 'text', text: '仍在运行' } })
          await new Promise((r) => setTimeout(r, 10_000))
        }
        return
      }
      const toolCallId = `call_${s.promptCount}`
      chunk('tool_call', {
        toolCallId,
        title: 'Run shell command',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'echo hello' },
      })
      if (text.includes('MALFORMED_PERM')) {
        const reply = await reverseRequest('session/request_permission', {
          sessionId: s.sid,
          toolCall: { toolCallId, title: 'Run shell command', kind: 'execute', status: 'pending' },
          options: [],
        })
        chunk('agent_message_chunk', {
          content: { type: 'text', text: `malformed=${JSON.stringify(reply && reply.result ? reply.result : reply && reply.error ? reply.error : null)}` },
        })
      }
      if (text.includes('NEED_PERM') && !p.closed) {
        const reply = await reverseRequest('session/request_permission', {
          sessionId: s.sid,
          toolCall: {
            toolCallId,
            title: 'Run shell command: rm -rf build',
            kind: 'execute',
            status: 'pending',
            rawInput: { command: 'rm -rf build' },
            content: [{ type: 'content', content: { type: 'text', text: 'rm -rf build' } }],
          },
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        })
        if (p.closed) return
        const outcome = reply && reply.outcome ? reply.outcome : null
        const picked = outcome && outcome.outcome === 'selected' ? outcome.optionId : 'cancelled'
        chunk('agent_message_chunk', { content: { type: 'text', text: `permission=${picked}` } })
      }
      chunk('tool_call_update', { toolCallId, status: 'completed' })
      chunk('agent_message_chunk', { content: { type: 'text', text: '完成' } })
      chunk('usage_update', { used: 1200, size: 200000 })
      finish({ stopReason: 'end_turn' })
    })().catch((e) => {
      chunk('agent_message_chunk', { content: { type: 'text', text: `fake error: ${e && e.message}` } })
      finish({ stopReason: 'end_turn' })
    })
  })
}
