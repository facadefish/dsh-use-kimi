/**
 * tests/install.test.mjs — installer wrapper stays a thin, predictable `dsh plugin add` caller.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPlan, parseArgs, latestPackFile } from '../bin/install.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('installer: link plan targets the requested DSH profile and this checkout', () => {
  const opts = parseArgs(['--profile', 'web', '--dsh', 'pnpm dsh'])
  const plan = buildPlan(opts, { rootDir: root })
  assert.equal(plan.install.command, 'pnpm')
  assert.deepEqual(plan.install.args, ['dsh', 'plugin', '--profile', 'web', 'add', `link:${root}`])
  assert.equal(plan.packCommand, null)
})

test('installer: pack plan packs first and installs the tarball', () => {
  const opts = parseArgs(['--pack', '--profile', 'web', '--dsh', 'dsh'])
  const plan = buildPlan(opts, { rootDir: root })
  assert.deepEqual(plan.packCommand.args, ['pack', '--json'])
  assert.ok(plan.install.args.includes('add'))
  assert.ok(plan.install.args[plan.install.args.length - 1].endsWith('dsh-use-kimi-0.5.0.tgz'))
})

test('installer: dry-run does not require a live DSH binary', () => {
  const opts = parseArgs(['--dry-run', '--profile', 'web', '--dsh', 'definitely-not-installed-dsh'])
  assert.equal(opts.dryRun, true)
  assert.equal(opts.profile, 'web')
})

test('installer: reads the packed filename from npm JSON output', () => {
  assert.equal(latestPackFile('[{"filename":"dsh-use-kimi-0.5.0.tgz"}]'), 'dsh-use-kimi-0.5.0.tgz')
  assert.equal(latestPackFile('noise\ndsh-use-kimi-0.5.0.tgz\n'), 'dsh-use-kimi-0.5.0.tgz')
})
