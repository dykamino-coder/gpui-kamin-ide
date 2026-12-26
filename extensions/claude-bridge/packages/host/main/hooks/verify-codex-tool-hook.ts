// A synced declaration is a session snapshot. Confirm the command against
// this profile at execution time, including plugin enablement and approvals.
import { isDeepStrictEqual } from 'node:util'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { collectPluginHooks } from '../plugins/hook-declarations'
import { filterApprovedHooks, rewritePluginMcpMatchers } from '../sync/plugin-hooks'
import { approvedProjectHooks } from '../sync/project-hooks'
import type { HookExecuteRequest } from './executor'
import { userHooks } from './user-hooks'

interface Declaration {
  source: 'user' | 'project' | 'plugin'
  matcher?: string
  handler: { type: string; command: string; args?: string[]; shell?: string; timeout?: number }
}

export async function verifyCodexToolHook(req: HookExecuteRequest, declaration: Declaration, cwd?: string): Promise<string | undefined> {
  const user = userHooks()
  if (user.broken) throw new Error('Cannot verify the current hook settings')
  const off = user.settings.disableAllHooks === true
  let verifiedPluginRoot: string | undefined
  let hooks: Record<string, unknown[]> | undefined
  if (!off && declaration.source === 'user' && !req.pluginId) hooks = user.hooks as Record<string, unknown[]>
  if (!off && declaration.source === 'project' && !req.pluginId && cwd) hooks = await approvedProjectHooks(cwd)
  if (!off && declaration.source === 'plugin' && req.pluginId) {
    const plugin = (await listEnabledInstalledPlugins({cwd})).find((p) => p.key === req.pluginId)
    if (plugin) {
      verifiedPluginRoot = plugin.installPath
      const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
      const actual = collectPluginHooks(plugin.installPath, manifest)
      hooks = rewritePluginMcpMatchers(plugin.name, filterApprovedHooks(plugin.key, actual))
    }
  }
  const groups = hooks?.[req.event] as Array<{ matcher?: string; hooks?: unknown[] }> | undefined
  const h = declaration.handler
  const maxTimeoutMs = (h?.timeout ?? 600) * 1000
  if (
    !h ||
    h.type !== 'command' ||
    req.command !== h.command ||
    req.shell !== h.shell ||
    typeof req.timeoutMs !== 'number' ||
    !Number.isFinite(req.timeoutMs) ||
    req.timeoutMs <= 0 ||
    req.timeoutMs > maxTimeoutMs ||
    !isDeepStrictEqual(req.args, h.args) ||
    !groups?.some(
      (group) => group.matcher === declaration.matcher && group.hooks?.some((handler) => isDeepStrictEqual(handler, h)),
    )
  ) {
    throw new Error(
      'The local command hook is disabled, changed, or has not been approved in this profile. Resynchronize the session.',
    )
  }
  return verifiedPluginRoot
}
