/**
 * index.js — Kimi 协同台 / Kimi Workbench (host half)
 *
 * What lives here and why:
 *   - exactly one `Hub` instance owns the KAP connection for the whole host process. Two
 *     connections would double-subscribe the event socket and fight over the single "watched"
 *     session, so the hub is created once in apply() and shared by routes and tools.
 *   - everything is registered inside `ctx.effect(...)` so a plugin reload/uninstall closes
 *     the socket, clears timers, ends SSE streams and removes every HTTP route and tool.
 *   - the plugin injects only `webServer` and `tools`: those are the two services it cannot
 *     fake. Everything else (working directory, locale on the client) is optional.
 */
import { Hub } from './lib/hub.js'
import { loadSettings } from './lib/settings.js'
import { registerRoutes } from './lib/routes.js'
import { registerTools } from './lib/tools.js'

export const name = 'dsh-use-kimi'
export const inject = ['webServer', 'tools']

export function apply(ctx) {
  const settings = loadSettings()
  const hub = new Hub(ctx, settings)

  ctx.effect(() => {
    hub.start()
    return () => hub.stop()
  }, 'dsh-use-kimi: KAP connection, pollers and SSE hub')

  ctx.effect(() => registerRoutes(ctx, hub), 'dsh-use-kimi: /kimi/api routes')
  ctx.effect(() => registerTools(ctx, hub), 'dsh-use-kimi: tools')
}