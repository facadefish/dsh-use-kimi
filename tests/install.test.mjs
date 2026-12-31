/**
 * tests/install.test.mjs — installer wrapper stays a thin, predictable `dsh plugin add` caller.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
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

function makeFakeDsh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh install test-'))
  const home = path.join(dir, 'home')
  fs.mkdirSync(path.join(home, 'profiles', 'web'), { recursive: true })
  const cmd = path.join(dir, 'fake dsh.cmd')
  fs.writeFileSync(cmd, '@echo off\r\necho %* > "%~dp0marker.txt"\r\nexit /b 0\r\n')
  return { dir, home, cmd, marker: path.join(dir, 'marker.txt') }
}

test('installer: executes a real .cmd launcher whose path contains spaces', () => {
  if (process.platform !== 'win32') return
  const { dir, home, cmd, marker } = makeFakeDsh()
  const res = spawnSync(process.execPath, [path.join(root, 'bin', 'install.mjs'), '--profile', 'web', '--dsh', cmd], {
    env: { ...process.env, DSH_HOME: home }, encoding: 'utf8', windowsHide: true,
  })
  assert.equal(res.status, 0, res.stderr)
  // spawnSpec quotes every argument for cmd.exe; the shim echoes those quotes literally.
  const calls = fs.readFileSync(marker, 'utf8').replace(/"/g, '')
  assert.match(calls, /plugin --profile web add link:/u)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('installer: refuses to initialize a missing profile before running DSH', () => {
  if (process.platform !== 'win32') return
  const { dir, home, cmd, marker } = makeFakeDsh()
  fs.rmSync(path.join(home, 'profiles', 'web'), { recursive: true, force: true })
  const res = spawnSync(process.execPath, [path.join(root, 'bin', 'install.mjs'), '--profile', 'web', '--dsh', cmd], {
    env: { ...process.env, DSH_HOME: home }, encoding: 'utf8', windowsHide: true,
  })
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /找不到 DSH profile/u)
  assert.equal(fs.existsSync(marker), false)
  fs.rmSync(dir, { recursive: true, force: true })
})
