/**
 * lib/settings.js — panel settings kept on disk outside the DSH profile.
 *
 * Why not export a `Config` from index.js? A Cordis `Config` requires schemastery, and this
 * bundle is intentionally dependency-free so that installing it can never fail on module
 * resolution. Settings therefore live in ~/.dsh/kimi-bridge/settings.json and are edited
 * through the panel's own settings section (POST /kimi/api/settings).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SETTINGS_DIR = path.join(os.homedir(), '.dsh', 'kimi-bridge')
export const SETTINGS_PATH = path.join(SETTINGS_DIR, 'settings.json')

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

export function loadSettings() {
  let stored = {}
  try {
    stored = pick(JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')))
  } catch {
    stored = {}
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