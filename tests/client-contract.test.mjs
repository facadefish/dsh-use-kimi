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

test('every new SSE connection (including the reconnect timer) clears the previous panel token first', () => {
  const effectStart = source.indexOf('const connect = () => {')
  assert.ok(effectStart > 0)
  const connectBody = source.slice(effectStart, effectStart + 1600)
  const resetAt = connectBody.indexOf("panelToken = ''")
  const newSourceAt = connectBody.indexOf('new EventSource')
  assert.ok(resetAt > 0, 'panelToken reset missing in connect()')
  assert.ok(newSourceAt > resetAt, 'panelToken reset must happen before opening the SSE stream')
  assert.ok(newSourceAt - resetAt < 300)
  // Browser-native EventSource auto-reconnect does not call connect(): its onerror handler
  // must drop the token as well until the new stream sends a fresh panel-token message.
  const onerrorAt = connectBody.indexOf('es.onerror = () => {')
  assert.ok(onerrorAt > 0)
  const onerrorBody = connectBody.slice(onerrorAt, onerrorAt + 400)
  assert.ok(onerrorBody.includes("panelToken = ''"), 'es.onerror must clear the old panel token')
})

test('the Kimi panel is discoverable from the right-sidebar guide', () => {
  // Without a guide entry the tab only appears after a task auto-opens it; users could
  // not open the panel themselves. The registration must offer a guide capsule with
  // localized title and description.
  const regStart = source.indexOf('sidebarRightTabs.register({')
  assert.ok(regStart > 0)
  const regBody = source.slice(regStart, regStart + 900)
  assert.ok(regBody.includes('guide: [{'), 'guide entry missing from tab registration')
  assert.ok(regBody.includes("id: 'open'"), 'guide entry id missing')
  assert.ok(regBody.includes("title: () => t('guide.title')"))
  assert.ok(regBody.includes("description: () => t('guide.description')"))
  for (const key of ["'guide.title':", "'guide.description':"]) {
    assert.equal(source.split(key).length - 1, 2, `${key} must exist in both zh and en dictionaries`)
  }
})

test('diagnostics UI: self-check strings are localized, wired to the API, and theme-only', () => {
  for (const key of [
    "'label.selfcheck':", "'btn.selfcheck':", "'btn.copyReport':",
    "'selfcheck.status.ok':", "'selfcheck.status.warn':", "'selfcheck.status.fail':", "'selfcheck.status.unknown':",
  ]) {
    assert.equal(source.split(key).length - 1, 2, `${key} must exist in both zh and en dictionaries`)
  }
  assert.match(source, /const doSelfcheck = useCallback\(async \(\) => \{[\s\S]{0,500}?\/selfcheck/u)
  assert.match(source, /const copySelfcheck = useCallback/u)
  assert.match(source, /scReport/u)
  // The self-check block must use DSH theme variables only (no literal hex colors).
  const block = source.split('\n').filter((line) => /^\.duk-(selfcheck|sc-)/u.test(line)).join('\n')
  assert.ok(block.length > 300)
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/u)
})

test('KAP continuation UI is opt-in, localized, and never part of the default flow', () => {
  for (const key of [
    "'label.kap.enabled':", "'btn.kap.list':", "'btn.kap.import':", "'label.replay.open':",
  ]) {
    assert.equal(source.split(key).length - 1, 2, `${key} must exist in both zh and en dictionaries`)
  }
  assert.match(source, /kapContinuationEnabled: Boolean\(settingsDraft\.kapContinuationEnabled\)/u)
  assert.match(source, /const doListKapSessions = useCallback/u)
  assert.match(source, /const doImportKap = useCallback/u)
  assert.match(source, /const doToggleReplay = useCallback/u)
  assert.match(source, /\/kap\/status\?sessionId=/u)
  assert.match(source, /\/kap\/import/u)
  // The KAP block must use DSH theme variables only.
  const block = source.split('\n').filter((line) => /^\.duk-(kap|replay|check)/u.test(line)).join('\n')
  assert.ok(block.length > 100)
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/u)
})
