/**
 * tests/manifest.test.mjs — static manifest & repo hygiene checks for v0.5.0.
 *
 * Why: v0.2.4 shipped a DSH range that promised 0.2.2+ while using APIs only stable in 0.4;
 * and the ACP rewrite must never add @deepseek-ai/* runtime deps (zero-resolution-risk rule
 * in AGENTS.md). These assertions fail fast before any runtime test.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

test('manifest: version 0.5.0 and DSH range covers 0.4.0-rc.2 but not 0.5 prereleases', () => {
  assert.equal(pkg.version, '0.5.0')
  assert.equal(pkg.engines.dsh, '>=0.4.0-rc.2 <0.5.0-0')
})

test('manifest: every exported / files entry exists', () => {
  const entries = [
    pkg.main,
    pkg.exports['./client'],
    pkg.exports['./cordis.patch.yml'],
    pkg.exports['./icon'],
    'locale/zh.json',
    'locale/en.json',
    'docs/DETAIL.md',
  ]
  for (const entry of entries) {
    assert.ok(fs.existsSync(path.join(root, entry)), `missing ${entry}`)
  }
  for (const file of ['index.js', 'client.js', 'lib/acp.js', 'lib/kap.js', 'lib/manager.js', 'lib/threads.js', 'lib/settings.js', 'lib/usage.js', 'lib/routes.js', 'lib/tools.js']) {
    assert.ok(fs.existsSync(path.join(root, file)), `missing ${file}`)
  }
  for (const gone of ['lib/hub.js', 'lib/ws.js']) {
    assert.ok(!fs.existsSync(path.join(root, gone)), `${gone} should be removed in v0.4.0`)
  }
})

test('manifest: no runtime @deepseek-ai dependencies and host code imports only node: / local files', () => {
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.peerDependencies, undefined)
  const files = ['index.js', 'lib/acp.js', 'lib/kap.js', 'lib/manager.js', 'lib/threads.js', 'lib/settings.js', 'lib/usage.js', 'lib/routes.js', 'lib/tools.js']
  for (const file of files) {
    const src = fs.readFileSync(path.join(root, file), 'utf8')
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
    for (const spec of imports) {
      assert.ok(spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../'), `${file} imports non-builtin ${spec}`)
    }
  }
})

test('manifest: client registers the Kimi collaboration tab and title, and uses the same id', () => {
  const src = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  assert.match(src, /id:\s*'dsh-use-kimi'/)
  assert.match(src, /TAB_KIND\s*=\s*'kimi-collaboration'/)
  assert.match(src, /sidebarRightTabs\.register/)
  assert.match(src, /slots\.inject\('sidebar\.right\.pane\.tab'/)
  assert.match(src, /slots\.inject\('sidebar\.right\.pane\.tab\.title'/)
  // title registration must appear exactly once (slot inject + slot name are one registration)
  assert.equal((src.match(/slots\.inject\('sidebar\.right\.pane\.tab\.title'/g) || []).length, 1)
  assert.equal((src.match(/name:\s*'sidebar\.right\.pane\.tab\.title'/g) || []).length, 1)
})

test('manifest: tools expose no permission-answering tool', () => {
  const src = fs.readFileSync(path.join(root, 'lib/tools.js'), 'utf8')
  const names = [...src.matchAll(/name:\s*'(kimi_[a-z_]+)'/g)].map((m) => m[1])
  assert.deepEqual(names, ['kimi_handoff', 'kimi_followup', 'kimi_status', 'kimi_wait', 'kimi_cancel', 'kimi_usage'])
  assert.doesNotMatch(src, /kimi_approve|kimi_resolve|resolvePermission/)
  // v0.4.1: kimi_handoff only creates new tasks (kind is internal, not a public parameter).
  const handoffBlock = src.slice(src.indexOf("name: 'kimi_handoff'"), src.indexOf("name: 'kimi_followup'"))
  assert.doesNotMatch(handoffBlock, /kind:\s*\{\s*type:\s*'string'/)
  assert.match(handoffBlock, /kind:\s*'handoff'/)
  // kimi_followup cannot override model/thinking/mode (no such parameters, closed schema).
  const followupBlock = src.slice(src.indexOf("name: 'kimi_followup'"), src.indexOf("name: 'kimi_status'"))
  assert.match(followupBlock, /taskId:\s*\{\s*type:\s*'string'/)
  assert.match(followupBlock, /additionalProperties:\s*false/)
  assert.doesNotMatch(followupBlock, /\bmodel:\s*\{\s*type/)
  assert.doesNotMatch(followupBlock, /\bthinking:\s*\{\s*type/)
  assert.doesNotMatch(followupBlock, /\bmode:\s*\{\s*type/)
})
