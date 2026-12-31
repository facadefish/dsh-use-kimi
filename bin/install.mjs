#!/usr/bin/env node
/**
 * bin/install.mjs — install this plugin into a DSH profile without remembering the CLI syntax.
 *
 * Why a wrapper: `dsh plugin --profile <name> add <spec>` is correct but easy to get wrong
 * (profile name, link vs tarball, and whether the command comes from the DSH checkout or a
 * global bin). This script only builds the command and prints it in dry-run mode; it never
 * edits DSH files directly, so DSH's own installer remains the single writer.
 *
 * Usage:
 *   node bin/install.mjs --profile web            # install this checkout as a link
 *   node bin/install.mjs --profile web --pack     # npm pack first, then install the tarball
 *   node bin/install.mjs --profile web --dry-run
 *   node bin/install.mjs --dsh "pnpm dsh"         # DSH CLI in a checkout
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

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
  // Windows paths may contain spaces; support simple quoting so `--dsh "C:\\Program Files\\dsh.cmd"`
  // still becomes one executable plus optional args.
  const parts = []
  const re = /"([^"]+)"|'([^']+)'|([^\s]+)/g
  let m
  while ((m = re.exec(String(input || '')))) parts.push(m[1] || m[2] || m[3])
  if (!parts.length) throw new Error('--dsh 不能为空')
  return parts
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

function run(cmd) {
  const res = spawnSync(cmd.command, cmd.args, { cwd: cmd.cwd || process.cwd(), stdio: 'inherit', windowsHide: true })
  if (res.error) throw res.error
  if (res.status !== 0) throw new Error(`命令失败（退出码 ${res.status}）：${cmd.command} ${cmd.args.join(' ')}`)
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
  if (plan.packCommand) {
    const res = spawnSync(plan.packCommand.command, plan.packCommand.args, { cwd: root, encoding: 'utf8', windowsHide: true })
    if (res.error) throw res.error
    if (res.status !== 0) throw new Error(`npm pack 失败（退出码 ${res.status}）：${(res.stderr || '').trim()}`)
    const filename = latestPackFile(res.stdout)
    if (!filename) throw new Error('npm pack 没有返回 tarball 文件名')
    plan.install.args[plan.install.args.length - 1] = path.join(root, filename)
    console.log(`已打包：${filename}`)
  }
  run(plan.install)
  console.log('安装完成。重启或刷新 DSH Web 后，在「开始」页点击「Kimi 协同」打开面板。')
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main() } catch (err) { console.error(`安装失败：${err && err.message ? err.message : err}`); process.exitCode = 1 }
}
