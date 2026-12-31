import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')

const EXPECTED_RANGE = '>=0.2.2-rc.5 <0.5.0-0'

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v)
  if (!m) throw new Error(`bad version: ${v}`)
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [] }
}

function cmp(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1
  }
  if (!a.pre.length && !b.pre.length) return 0
  if (!a.pre.length) return 1
  if (!b.pre.length) return -1
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xn = typeof x === 'number'
    const yn = typeof y === 'number'
    if (xn && yn) return x < y ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

// DSH calls semver.satisfies(runtime, range, { includePrerelease: true }).
function satisfies(version, range) {
  const v = parse(version)
  return range.split(/\s+/).every((part) => {
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(part)
    const op = m[1] || '='
    const t = parse(m[2])
    const c = cmp(v, t)
    if (op === '>=') return c >= 0
    if (op === '<=') return c <= 0
    if (op === '>') return c > 0
    if (op === '<') return c < 0
    return c === 0
  })
}

test('engines.dsh declares DSH 0.4 support without over-claiming 0.5', () => {
  assert.equal(pkg.engines?.dsh, EXPECTED_RANGE)
  for (const ok of ['0.2.2-rc.5', '0.2.3', '0.3.0-rc.4', '0.3.0', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0']) {
    assert.equal(satisfies(ok, EXPECTED_RANGE), true, `${ok} should be accepted`)
  }
  for (const bad of ['0.2.2-rc.4', '0.5.0-rc.1', '0.5.0-0', '0.5.0', '0.6.0']) {
    assert.equal(satisfies(bad, EXPECTED_RANGE), false, `${bad} should be rejected`)
  }
})

test('package version matches the top CHANGELOG heading', () => {
  const top = changelog.split('\n').find((line) => /^## \d+\.\d+\.\d+/.test(line))
  assert.ok(top, 'CHANGELOG has a released version heading')
  assert.equal(top.match(/^## (\d+\.\d+\.\d+)/)[1], pkg.version)
})
