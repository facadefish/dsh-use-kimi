/**
 * lib/settings.js — panel settings kept on disk outside the DSH profile.
 *
 * Why not export a `Config` from index.js? A Cordis `Config` requires schemastery, and this
 * bundle is intentionally dependency-free so that installing it can never fail on module
 * resolution. Settings therefore live in ~/.dsh/dsh-use-kimi/settings.json and are edited
 * through the panel's own settings section (POST /kimi/api/settings).
 *
 * The v0.1 build used ~/.dsh/kimi-bridge (the pre-rename plugin id). That file is still read
 * as a fallback so an in-place upgrade keeps its settings, but everything is written to the
 * new path — the old name must not creep back into user-visible behaviour.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SETTINGS_DIR = path.join(os.homedir(), '.dsh', 'dsh-use-kimi')
export const SETTINGS_PATH = path.join(SETTINGS_DIR, 'settings.json')

/** v0.1 location, read-only fallback for upgrades from the pre-rename id. */
export const LEGACY_SETTINGS_PATH = path.join(os.homedir(), '.dsh', 'kimi-bridge', 'settings.json')

export const DEFAULT_SETTINGS = {
  /** try to start `kimi web` automatically when no instance answers */
  autoStart: true,
  /** empty = keep whatever the Kimi config.toml default is */
  defaultModel: '',
  /** manual is the only mode where approvals are surfaced to a human */
  defaultPermissionMode: 'manual',
  /** default working directory for sessions created from the panel */
  defaultCwd: '',
  /** session list polling interval, milliseconds */
  pollMs: 5000,
  /** override the kimi executable path (empty = auto) */
  kimiBin: '',
}

function pick(value) {
  return value && typeof value === 'object' ? value : {}
}

function readJsonFile(file) {
  return pick(JSON.parse(fs.readFileSync(file, 'utf8')))
}

export function loadSettings() {
  let stored = {}
  try {
    stored = readJsonFile(SETTINGS_PATH)
  } catch {
    // No settings at the current path yet: an upgrade from v0.1 keeps working via the
    // legacy file, which the next save migrates to SETTINGS_PATH.
    try {
      stored = readJsonFile(LEGACY_SETTINGS_PATH)
    } catch {
      stored = {}
    }
  }
  const merged = { ...DEFAULT_SETTINGS, ...stored }
  const mode = String(merged.defaultPermissionMode || 'manual')
  merged.defaultPermissionMode = ['manual', 'auto', 'yolo'].includes(mode) ? mode : 'manual'
  merged.pollMs = Math.min(60000, Math.max(1000, Number(merged.pollMs) || DEFAULT_SETTINGS.pollMs))
  merged.autoStart = Boolean(merged.autoStart)
  merged.defaultModel = String(merged.defaultModel || '')
  merged.defaultCwd = String(merged.defaultCwd || '')
  merged.kimiBin = String(merged.kimiBin || '')
  return merged
}

export function saveSettings(settings) {
  const next = { ...DEFAULT_SETTINGS, ...pick(settings) }
  fs.mkdirSync(SETTINGS_DIR, { recursive: true })
  const tmp = `${SETTINGS_PATH}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, SETTINGS_PATH)
  return loadSettings()
}

/** Apply a partial patch and return the normalized result. */
export function updateSettings(patch) {
  const current = loadSettings()
  return saveSettings({ ...current, ...pick(patch) })
}