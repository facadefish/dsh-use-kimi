/**
 * lib/ws.js — minimal RFC6455 WebSocket client that can send an Authorization header.
 *
 * Why this file exists: the KAP event socket (`/api/v1/ws`) authenticates with
 * `Authorization: Bearer <token>`, and Node's built-in `WebSocket` (undici) has no way to
 * attach request headers. Query-string tokens are rejected by the server. So we hand-roll
 * the client handshake on top of `node:http` and implement just enough of the framing rules
 * for a JSON command/event socket:
 *
 *   - client -> server frames MUST be masked (4-byte mask, XOR payload)
 *   - text=0x1, close=0x8, ping=0x9, pong=0xA
 *   - fragmentation is accumulated and only dispatched on FIN
 *   - payload length 126/127 extended forms are decoded as well
 *
 * The class is deliberately transport-only: no retry, no heartbeat policy, no event routing.
 * Those belong to the hub so that a single place owns connection state.
 */
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'

const OP_TEXT = 0x1
const OP_CLOSE = 0x8
const OP_PING = 0x9
const OP_PONG = 0xa

/** Build one client->server frame (always masked). */
function encodeFrame(payloadBuf, opcode = OP_TEXT) {
  const len = payloadBuf.length
  let header
  if (len < 126) {
    header = Buffer.alloc(2)
    header[1] = 0x80 | len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[1] = 0x80 | 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  header[0] = 0x80 | opcode
  const mask = crypto.randomBytes(4)
  const masked = Buffer.alloc(len)
  for (let i = 0; i < len; i += 1) masked[i] = payloadBuf[i] ^ mask[i & 3]
  return Buffer.concat([header, mask, masked])
}

export class WsClient {
  /**
   * @param {object} opts
   * @param {string} opts.url        e.g. http://127.0.0.1:53603/api/v1/ws
   * @param {string} opts.token      bearer token
   * @param {(msg:any)=>void} [opts.onMessage]  parsed JSON frames
   * @param {()=>void} [opts.onOpen]
   * @param {(code:number, reason:string)=>void} [opts.onClose]
   * @param {(err:Error)=>void} [opts.onError]
   */
  constructor(opts) {
    this.opts = opts
    this.socket = null
    this.open = false
    this.closedByUs = false
    this.pending = []
    this._send = null
    this._req = null
  }

  connect() {
    if (this._req || this.socket) return
    const u = new URL(this.opts.url)
    const lib = u.protocol === 'https:' ? https : http
    const key = crypto.randomBytes(16).toString('base64')
    const req = lib.request({
      host: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        Authorization: `Bearer ${this.opts.token}`,
      },
    })
    this._req = req

    req.on('upgrade', (_res, socket, head) => {
      this._req = null
      this.socket = socket
      this.open = true
      socket.setNoDelay(true)

      const send = (obj) => {
        if (!this.socket || this.socket.destroyed) return false
        try {
          this.socket.write(encodeFrame(Buffer.from(JSON.stringify(obj), 'utf8'), OP_TEXT))
          return true
        } catch {
          return false
        }
      }
      this._send = send

      // Anything the server pushed before we were listening (rare, but possible).
      const queued = this.pending
      this.pending = []
      if (queued.length) for (const m of queued) send(m)
      if (this.opts.onOpen) this.opts.onOpen()

      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0)
      let fragOpcode = 0
      let frag = []

      const dispatch = (payload, opcode) => {
        if (opcode === OP_PING) {
          try {
            socket.write(encodeFrame(payload, OP_PONG))
          } catch {
            /* socket already gone */
          }
          return
        }
        if (opcode === OP_PONG) return
        if (opcode === OP_CLOSE) {
          this._teardown(1000, 'server-close')
          return
        }
        // text / binary / continuation
        let text
        try {
          text = payload.toString('utf8')
        } catch {
          return
        }
        let msg
        try {
          msg = JSON.parse(text)
        } catch {
          return // a non-JSON frame is not something KAP sends; ignore rather than crash
        }
        if (this.opts.onMessage) {
          try {
            this.opts.onMessage(msg)
          } catch (err) {
            if (this.opts.onError) this.opts.onError(err)
          }
        }
      }

      socket.on('data', (chunk) => {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
        for (;;) {
          if (buf.length < 2) return
          const fin = (buf[0] & 0x80) !== 0
          const opcode = buf[0] & 0x0f
          const masked = (buf[1] & 0x80) !== 0
          let len = buf[1] & 0x7f
          let off = 2
          if (len === 126) {
            if (buf.length < 4) return
            len = buf.readUInt16BE(2)
            off = 4
          } else if (len === 127) {
            if (buf.length < 10) return
            len = Number(buf.readBigUInt64BE(2))
            off = 10
          }
          const maskLen = masked ? 4 : 0
          if (buf.length < off + maskLen + len) return
          let payload = buf.subarray(off + maskLen, off + maskLen + len)
          if (masked) {
            const mask = buf.subarray(off, off + 4)
            payload = Buffer.from(payload)
            for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3]
          }
          buf = buf.subarray(off + maskLen + len)

          // Control frames may interleave with fragments and are never fragmented.
          if (opcode >= 0x8) {
            dispatch(payload, opcode)
            continue
          }
          if (!fin) {
            if (frag.length === 0) fragOpcode = opcode
            frag.push(payload)
            continue
          }
          if (frag.length) {
            frag.push(payload)
            const whole = Buffer.concat(frag)
            frag = []
            dispatch(whole, fragOpcode || opcode)
          } else {
            dispatch(payload, opcode)
          }
        }
      })

      socket.on('close', () => this._teardown(1006, 'socket-closed'))
      socket.on('error', (err) => {
        if (this.opts.onError) this.opts.onError(err)
        this._teardown(1006, 'socket-error')
      })
    })

    req.on('response', (res) => {
      this._req = null
      const err = new Error(`websocket handshake failed: HTTP ${res.statusCode}`)
      if (this.opts.onError) this.opts.onError(err)
      this._teardown(1006, 'handshake-failed')
    })
    req.on('error', (err) => {
      this._req = null
      if (this.opts.onError) this.opts.onError(err)
      this._teardown(1006, 'request-error')
    })
    req.end()
  }

  /** Send a JSON command; queued until the socket is open. */
  send(obj) {
    if (this._send && this.open) {
      return this._send(obj)
    }
    // Queue only while a handshake is in flight; after a close the caller must reconnect.
    if (this._req) {
      this.pending.push(obj)
      return true
    }
    return false
  }

  close(code = 1000) {
    this.closedByUs = true
    this.pending = []
    const socket = this.socket
    if (!socket) {
      if (this._req) {
        try {
          this._req.destroy()
        } catch {
          /* ignore */
        }
        this._req = null
      }
      return
    }
    try {
      const p = Buffer.alloc(2)
      p.writeUInt16BE(code, 0)
      socket.write(encodeFrame(p, OP_CLOSE))
    } catch {
      /* ignore */
    }
    try {
      socket.end()
    } catch {
      /* ignore */
    }
    this._teardown(code, 'client-close')
  }

  _teardown(code, reason) {
    const socket = this.socket
    this.socket = null
    this._send = null
    if (socket) {
      try {
        socket.destroy()
      } catch {
        /* ignore */
      }
    }
    const wasOpen = this.open
    this.open = false
    if (wasOpen || !this.closedByUs) {
      if (this.opts.onClose) this.opts.onClose(code, reason)
    }
  }
}