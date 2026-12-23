import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function loadRelTime() {
  const marker = '    // ---------------------------------------------------------------- plugin half'
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
    .replace(marker, '    globalThis.__relTime = relTime\n\n' + marker)
  let registration
  const context = {
    window: {
      __ModuleLoader__: {
        load(value) {
          registration = value
        },
      },
    },
  }
  vm.runInNewContext(source, context)
  registration.factory(() => ({ createElement() {} }))
  return context.__relTime
}

test('relTime formats future reset times as durations, not past timestamps', () => {
  const relTime = loadRelTime()
  const zh = {
    'time.now': '刚刚',
    'time.second': '{n} 秒',
    'time.minute': '{n} 分钟',
    'time.hourShort': '{n} 小时',
    'time.dayShort': '{n} 天',
  }
  const t = (key) => zh[key] || key
  const future = new Date(Date.now() + 5 * 60_000).toISOString()
  assert.equal(relTime(future, t), '5 分钟')
})
