#!/usr/bin/env node
/**
 * bin/install.mjs — install this plugin into a DSH profile without remembering the CLI syntax.
 *
 * Why a wrapper: `dsh plugin --profile <name> add <spec>` is correct but easy to get wrong
 * (profile name, link vs tarball, and whether the command comes from the DSH checkout or a
 * global bin). This script only builds and executes the command; it never edits DSH files
 * directly, so DSH's own installer remains the single writer.
 *
 * Windows `.cmd`/`.bat` launchers are executed through the same `spawnSpec()` helper as the
 * ACP client, because Node cannot spawn those shims directly (EINVAL).
 *
 * Usage:
 *   node bin/install.mjs --profile web            # install this checkout as a link
 *   node bin/install.mjs --profile web --pack     # npm pack first, then install the tarball
 *   node bin/install.mjs --profile web --dry-run
 *   node bin/install.mjs --dsh "pnpm dsh"         # DSH CLI in a checkout
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { spawnSpec } from '../lib/acp.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

export function parseArgs(argv = process.argv.slice(2)) {
  const opts = { profile: 'web', pack: false, dryRun: false, dsh: process.env.DSH_BIN || 'dsh' }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--profile') opts.profile = String(argv[++i] || '').trim() || 'web'
    else if (a === '--pack') opts.pack = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--dsh') opts.dsh = String(argv[++i] || '').trim() || 'dsh'
    else if (a === '--help' || a === '-h') opts.help = true
    else throw new Error(`未知参数：${a}`)
  }
  return opts
}

function splitCommand(input) {
  // If the whole value is an existing path (possibly containing spaces), treat it as the
  // executable itself. argv has already removed the shell quotes around `--dsh "C:\A B\dsh.cmd"`.
  const raw = String(input || '').trim()
  if (raw && fs.existsSync(raw)) return [raw]
  const parts = []
  const re = /"([^"]+)"|'([^']+)'|([^\s]+)/g
  let m
  while ((m = re.exec(raw))) parts.push(m[1] || m[2] || m[3])
  if (!parts.length) throw new Error('--dsh 不能为空')
  return parts
}

/** Resolve a bare command name through PATH/PATHEXT so `.cmd` shims reach spawnSpec(). */
function resolveExecutable(name) {
  const command = String(name || '')
  if (!command) return command
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) return command
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : ['']
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return command
}

export function buildPlan(opts, { rootDir = root } = {}) {
  const dsh = splitCommand(opts.dsh || 'dsh')
  const profile = String(opts.profile || 'web')
  const base = { command: dsh[0], args: [...dsh.slice(1), 'plugin', '--profile', profile, 'add'] }
  let spec
  let packCommand = null
  if (opts.pack) {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
    packCommand = { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', args: ['pack', '--json'], cwd: rootDir }
    spec = path.join(rootDir, `${pkg.name}-${pkg.version}.tgz`) // replaced by the real packed filename after pack
  } else {
    spec = `link:${rootDir}`
  }
  return { install: { ...base, args: [...base.args, spec] }, packCommand, spec }
}

export function latestPackFile(stdout) {
  try {
    const parsed = JSON.parse(String(stdout || '').trim())
    if (Array.isArray(parsed) && parsed[0] && parsed[0].filename) return String(parsed[0].filename)
  } catch { /* fall through */ }
  const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean)
  const line = lines.reverse().find((l) => l.trim().endsWith('.tgz'))
  return line ? line.trim() : ''
}

function runSync(cmd, { encoding = null } = {}) {
  const bin = resolveExecutable(cmd.command)
  const spec = spawnSpec(bin, cmd.args, cmd.cwd || process.cwd(), process.env)
  return spawnSync(spec.command, spec.argv, {
    ...spec.options,
    stdio: encoding ? 'pipe' : 'inherit',
    encoding: encoding || undefined,
    windowsHide: true,
  })
}

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** Fail before touching DSH when the named profile does not exist. */
export function assertProfileExists(profile, { home = dshHome() } = {}) {
  const dir = path.join(home, 'profiles', String(profile || 'web'))
  if (!fs.existsSync(dir)) {
    throw new Error(`找不到 DSH profile「${profile}」：${dir}。请先用 DSH 初始化该 profile，或用 --profile 指定已存在的 profile。`)
  }
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  if (opts.help) {
    console.log('用法：node bin/install.mjs [--profile web] [--pack] [--dry-run] [--dsh "pnpm dsh"]')
    return 0
  }
  if (!fs.existsSync(path.join(root, 'package.json'))) throw new Error(`找不到 package.json：${root}`)
  const plan = buildPlan(opts)
  if (opts.dryRun) {
    if (plan.packCommand) console.log(`${plan.packCommand.command} ${plan.packCommand.args.join(' ')}`)
    console.log(`${plan.install.command} ${plan.install.args.join(' ')}`)
    return 0
  }
  assertProfileExists(opts.profile)
  if (plan.packCommand) {
    const res = runSync(plan.packCommand, { encoding: 'utf8' })
    if (res.error) throw res.error
    if (res.status !== 0) throw new Error(`npm pack 失败（退出码 ${res.status}）：${(res.stderr || '').trim()}`)
    const filename = latestPackFile(res.stdout)
    if (!filename) throw new Error('npm pack 没有返回 tarball 文件名')
    plan.install.args[plan.install.args.length - 1] = path.join(root, filename)
    console.log(`已打包：${filename}`)
  }
  const res = runSync(plan.install)
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error(`命令失败（退出码 ${res.status}）：${plan.install.command} ${plan.install.args.join(' ')}`)
  }
  console.log('安装完成。重启或刷新 DSH Web 后，在「开始」页点击「Kimi 协同」打开面板。')
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main() } catch (err) { console.error(`安装失败：${err && err.message ? err.message : err}`); process.exitCode = 1 }
}
