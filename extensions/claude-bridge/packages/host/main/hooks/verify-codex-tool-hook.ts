// A synced declaration is a session snapshot. Confirm the command against
// this profile at execution time, including plugin enablement and approvals.
import { isDeepStrictEqual } from 'node:util'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { collectPluginHooks } from '../plugins/hook-declarations'
import { approvedPluginHooks, rewritePluginMcpMatchers } from '../sync/plugin-hooks'
import { approvedProjectHooks } from '../sync/project-hooks'
import type { HookExecuteRequest } from './executor'
import { userHooks } from './user-hooks'

interface Declaration {
  source: 'user' | 'project' | 'plugin'
  matcher?: string
  handler: { type: string; command: string; args?: string[]; shell?: string; timeout?: number }
}

type Group = { matcher?: string; engines?: string[]; hooks?: Declaration['handler'][] }

async function installedCommand(req: HookExecuteRequest, cwd?: string) {
  const plugin = (await listEnabledInstalledPlugins({ cwd })).find(p => p.key === req.pluginId)
  if (!plugin) return
  const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
  const actual = collectPluginHooks(plugin.installPath, manifest)
  const hooks = rewritePluginMcpMatchers(plugin.name, await approvedPluginHooks(plugin, actual, cwd))
  return { root: plugin.installPath, hooks }
}

function matches(req: HookExecuteRequest, h: Declaration['handler']): boolean {
  return h?.type === 'command' && req.command === h.command && req.shell === h.shell &&
    typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0 &&
    req.timeoutMs <= (h.timeout ?? 600) * 1000 && isDeepStrictEqual(req.args, h.args)
}

/** Earlier session frames carry the command without the full declaration.
 * Still resolve it in the trusted tab folder and require a current approval. */
export async function verifyPluginCommand(req: HookExecuteRequest, cwd?: string): Promise<string> {
  const user = userHooks()
  if (user.broken || user.settings.disableAllHooks === true) throw new Error('Plugin hooks are disabled or unreadable.')
  const current = await installedCommand(req, cwd)
  const groups = current?.hooks[req.event] as Group[] | undefined
  if (current && groups?.some(group => group.engines?.[0] === req.engine && group.hooks?.some(h => matches(req, h))))
    return current.root
  throw new Error('The plugin command is no longer approved for this chat. Resynchronize the session.')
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
    const current = await installedCommand(req, cwd)
    verifiedPluginRoot = current?.root
    hooks = current?.hooks
  }
  const groups = hooks?.[req.event] as Group[] | undefined
  const h = declaration.handler
  if (!matches(req, h) || !groups?.some(group => group.matcher === declaration.matcher &&
    (declaration.source !== 'plugin' || group.engines?.[0] === req.engine) && group.hooks?.some(handler => isDeepStrictEqual(handler, h)))) {
    throw new Error(
      'The local command hook is disabled, changed, or has not been approved in this profile. Resynchronize the session.',
    )
  }
  return verifiedPluginRoot
}
