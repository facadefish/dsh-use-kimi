/**
 * tests/client-contract.test.mjs — static regression checks for the browser bundle
 * (client.js is loaded through `window.__ModuleLoader__`, not importable in Node).
 * Guards: (1) every request response is applied only if the DSH session that started it
 * is still the one shown (`applyStateResponse(data, sid)` + `sidRef` guard); (2) a new SSE
 * connection clears the previous per-connection panel token first.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

test('client state responses are guarded by the session that started the request', () => {
  assert.match(source, /const applyStateResponse = useCallback\(\(data, fromSid\) => \{[\s\S]{0,400}?if \(fromSid !== sidRef\.current\) return/)
  const calls = source.match(/applyStateResponse\([^)]*\)/g) || []
  const invocationCalls = calls.filter((c) => !c.startsWith('applyStateResponse ='))
  assert.ok(invocationCalls.length >= 8, `expected >=8 applyStateResponse calls, got ${invocationCalls.length}`)
  for (const call of invocationCalls) assert.equal(call, 'applyStateResponse(data, sid)', `unguarded call: ${call}`)
  assert.doesNotMatch(source, /if \(data\.state\) applyStateResponse\(data\)/)
})

test('a new SSE connection clears the previous panel token before receiving a new one', () => {
  const effectStart = source.indexOf('const connect = () => {')
  assert.ok(effectStart > 0)
  const beforeConnect = source.slice(0, effectStart)
  const resetAt = beforeConnect.lastIndexOf("panelToken = ''")
  assert.ok(resetAt > 0, 'panelToken reset missing before SSE connect')
  const resetWindow = beforeConnect.slice(resetAt)
  assert.ok(resetWindow.length < 400, 'panelToken reset should sit at the start of the SSE effect')
})
