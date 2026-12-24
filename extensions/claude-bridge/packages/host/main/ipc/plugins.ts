import { registerContentHandlers } from './plugins/handlers-content'
import { registerOptionsHandlers } from './plugins/handlers-options'
import { registerBrowseHandlers } from './plugins/handlers-browse'
import { registerInstallHandlers } from './plugins/handlers-install'
import { registerSourceHandlers } from './plugins/handlers-source'
import { registerCompatibilityIPC } from './plugins/compatibility'
import { invalidateSkillsCache } from './skills-agents'

/** Context passed to registerPluginsIPC — provides side-effect entry points
 *  the handlers need (e.g. notifying MCP about plugin enable/disable). */
export interface PluginsIPCContext {
  /** Trigger an MCP re-discovery so plugin-sourced servers become live after
   *  install / sync / uninstall / refresh. Returns a promise when supplied. */
  reloadPluginRuntime?: () => Promise<void> | void
  /** What the compatibility report is made of besides the plugins themselves. */
  compatibility?: Parameters<typeof registerCompatibilityIPC>[0]
}

export function registerPluginsIPC(ctx: PluginsIPCContext = {}): () => Promise<void> {
  // Bind ctx.reloadPluginRuntime → tolerant async wrapper used by handlers
  // that mutate the installed-plugin set (install / uninstall / sync /
  // refresh). MCP re-discovery picks up plugin-sourced servers without
  // restart. Errors are logged and swallowed so a broken reload doesn't
  // poison an otherwise-successful install.
  async function reloadRuntime(): Promise<void> {
    invalidateSkillsCache()
    try { await ctx.reloadPluginRuntime?.() } catch (err) {
      console.warn('[plugins] reloadPluginRuntime failed:', err instanceof Error ? err.message : err)
    }
  }

  registerContentHandlers()
  registerOptionsHandlers(reloadRuntime)
  registerBrowseHandlers()
  registerInstallHandlers(reloadRuntime)
  registerSourceHandlers(reloadRuntime)
  if (ctx.compatibility) registerCompatibilityIPC(ctx.compatibility)
  return reloadRuntime
}
