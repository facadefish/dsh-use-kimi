/**
 * lib/settings.js — panel settings kept on disk outside the DSH profile.
 *
 * Why not export a `Config` from index.js? A Cordis `Config` requires schemastery, and this
 * bundle is intentionally dependency-free so that installing it can never fail on module
 * resolution. Settings therefore live in ~/.dsh/dsh-use-kimi/settings.json and are edited
 * through the panel's own settings section (POST /kimi/api/settings).
 *
 * v0.4.0 is ACP-first: the old KAP-only keys (autoStart, pollMs, defaultPermissionMode) are
 * intentionally ignored. The defaults are chosen so a fresh install never silently switches
 * Kimi into an auto-approving mode — ACP `session/new` inherits `auto` on this machine, so
 * `defaultMode` is `default` and the manager verifies the effective mode after every
 * `session/set_mode`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Storage root; honours DSH_USE_KIMI_HOME (same override as lib/threads.js) for tests/portable installs. */
export function settingsDir() {
  return process.env.DSH_USE_KIMI_HOME || path.join(os.homedir(), '.dsh', 'dsh-use-kimi')
}

export function settingsPath() {
  return path.join(settingsDir(), 'settings.json')
}

/** v0.1 location, read-only fallback for upgrades from the pre-rename id. */
export function legacySettingsPath() {
  return path.join(path.dirname(settingsDir()), 'kimi-bridge', 'settings.json')
}

export const ACP_MODES = ['default', 'plan', 'auto', 'yolo']
export const THINKING_LEVELS = ['low', 'high', 'max']

export const DEFAULT_SETTINGS = {
  /** override the `kimi` executable path (empty = auto: KIMI_CODE_HOME/bin or PATH) */
  kimiBin: '',
  /** empty = keep whatever the Kimi config.toml default is */
  defaultModel: '',
  /** empty = keep whatever the Kimi config.toml default is */
  defaultThinking: '',
  /** manual approval mode; never silently auto-approve new sessions */
  defaultMode: 'default',
  /** fallback working directory when a DSH session has no cwd */
  defaultCwd: '',
  /** retire an idle ACP child process after this many minutes (0 = keep until host stops) */
  idleMinutes: 15,
  /** read-only KAP usage poll interval, seconds (0 = manual refresh only) */
  usagePollSeconds: 120,
  /**
   * Opt-in: list local Kimi Web (KAP) sessions and import one as a new thread through
   * ACP `session/load`. Default false: without it the panel never enumerates KAP sessions.
   */
  kapContinuationEnabled: false,
}

function pick(value) {
  return value && typeof value === 'object' ? value : {}
}

function readJsonFile(file) {
  return pick(JSON.parse(fs.readFileSync(file, 'utf8')))
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

export function normalizeSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...pick(raw) }
  merged.kimiBin = String(merged.kimiBin || '').trim()
  merged.defaultModel = String(merged.defaultModel || '').trim()
  merged.defaultThinking = THINKING_LEVELS.includes(merged.defaultThinking) ? merged.defaultThinking : ''
  merged.defaultMode = ACP_MODES.includes(merged.defaultMode) ? merged.defaultMode : 'default'
  merged.defaultCwd = String(merged.defaultCwd || '').trim()
  merged.idleMinutes = clampInt(merged.idleMinutes, 0, 600, DEFAULT_SETTINGS.idleMinutes)
  merged.usagePollSeconds = clampInt(merged.usagePollSeconds, 0, 3600, DEFAULT_SETTINGS.usagePollSeconds)
  merged.kapContinuationEnabled = merged.kapContinuationEnabled === true
  return merged
}

export function loadSettings() {
  let stored = {}
  try {
    stored = readJsonFile(settingsPath())
  } catch {
    // No settings at the current path yet: an upgrade from v0.1 keeps working via the
    // legacy file, which the next save migrates to settingsPath().
    try {
      stored = readJsonFile(legacySettingsPath())
    } catch {
      stored = {}
    }
  }
  return normalizeSettings(stored)
}

export function saveSettings(settings) {
  const next = normalizeSettings(settings)
  const dir = settingsDir()
  const file = settingsPath()
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return next
}

/** Apply a partial patch and return the normalized result. */
export function updateSettings(patch) {
  const current = loadSettings()
  return saveSettings({ ...current, ...pick(patch) })
}
