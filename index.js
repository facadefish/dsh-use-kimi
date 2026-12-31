/**
 * index.js — dsh-use-kimi v0.4.0 (host half): ACP-first Kimi collaboration side panel.
 *
 * What lives here and why:
 *   - one `Manager` instance per host process owns all ACP child processes, threads, timers
 *     and the SSE subscriber set; routes and tools share it so they never fight over state;
 *   - everything is registered inside `ctx.effect(...)` so plugin reload/uninstall closes
 *     ACP children, clears timers, ends SSE streams and removes every HTTP route and tool;
 *   - injected services: `webServer` (prefix route /kimi/api), `tools` (five model tools),
 *     `sessions` (resolve the DSH session working directory from a session id). All are
 *     required because the panel/tools are useless without them.
 */
import { KimiManager } from './lib/manager.js'
import { loadSettings } from './lib/settings.js'
import { registerRoutes } from './lib/routes.js'
import { registerTools } from './lib/tools.js'

export const name = 'dsh-use-kimi'
export const inject = ['webServer', 'tools', 'sessions']

export function apply(ctx) {
  const settings = loadSettings()
  const debug = Boolean(process.env.DSH_USE_KIMI_DEBUG)
  const manager = new KimiManager({
    settings,
    getSessionCwd: (sessionId) => {
      try {
        const session = ctx.sessions && typeof ctx.sessions.get === 'function' ? ctx.sessions.get(sessionId) : undefined
        const cwd = session && session.header ? session.header.cwd : undefined
        return typeof cwd === 'string' && cwd ? cwd : undefined
      } catch {
        return undefined
      }
    },
    log: debug ? (...args) => console.error('[dsh-use-kimi]', ...args) : () => {},
  })

  ctx.effect(() => {
    manager.start()
    return () => manager.stop()
  }, 'dsh-use-kimi: ACP manager, usage poller and SSE streams')

  ctx.effect(() => registerRoutes(ctx, manager), 'dsh-use-kimi: /kimi/api routes')
  ctx.effect(() => registerTools(ctx, manager), 'dsh-use-kimi: model tools')
}
