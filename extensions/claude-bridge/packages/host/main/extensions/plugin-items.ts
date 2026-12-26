import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ExtensionItem, ExtensionProblem } from '@kamin/bridge-contracts/extension-item'
import type { PluginCompatibility } from '@kamin/bridge-contracts/plugin-compatibility'
import type { InstalledPlugin } from '../plugins/enabled'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { emptyOption, savedPluginOptions } from '../plugins/installed'
import type { InstalledPluginInfo } from '@kamin/bridge-contracts/plugin-contents'
import { installedPlugins } from '../plugins/installed-list'
import type { PendingPluginHookApproval } from '../sync/hook-approvals'
import { pluginEngines, reportedPlugin, type ServerReport } from './engines'

export interface PluginSurroundings {
  /** The plugins a chat in the folder uses. */
  running: readonly InstalledPlugin[]
  waiting: readonly PendingPluginHookApproval[]
  /** The connectors of the folder: a plugin's are among them. */
  connectors: readonly ExtensionItem[]
  server: ServerReport
}

/** An installed plugin as its files say. */
export interface PluginFiles {
  id: string
  plugin: InstalledPluginInfo
  /** Options it needs that have no value. */
  missing: ExtensionProblem[]
}

export const readPluginFiles = async (): Promise<PluginFiles[]> =>
  Promise.all((await installedPlugins()).map(async (plugin) => {
    const id = plugin.marketplace ? `${plugin.name}@${plugin.marketplace}` : plugin.name
    return { id, plugin, missing: await missingOptions(id, plugin) }
  }))

async function missingOptions(id: string, plugin: InstalledPluginInfo): Promise<ExtensionProblem[]> {
  const { userConfig } = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
  const { options, secrets } = savedPluginOptions(id)
  return Object.entries<any>(userConfig ?? {})
    .filter(([key, spec]) => spec?.required === true && emptyOption(secrets[key] ?? options[key] ?? spec.default))
    .map(([key, spec]) => ({
      code: 'option-missing', text: `Its option "${typeof spec.title === 'string' ? spec.title : key}" has no value.`, fix: 'Fill it in.',
    }))
}

/** What keeps a plugin that is on from working in full. */
function problemsOf(
  { id, plugin, missing }: PluginFiles, reported: PluginCompatibility | string, { waiting, connectors }: PluginSurroundings,
): ExtensionProblem[] {
  const review = waiting.find((one) => one.pluginId === id)
  const unseen = review?.hooks.filter((hook) => !review.approvedHashes.includes(hook.hash)).length ?? 0
  const notCarried = typeof reported === 'string' ? undefined : reported.notCarried
  return [
    ...(unseen ? [{ code: 'hooks-wait' as const, text: `Hooks that wait for approval and do not run: ${unseen}.`, fix: 'Review its hooks.' }] : []),
    ...missing,
    ...plugin.dependencies.filter((one) => !one.enabled).map((one): ExtensionProblem => one.installed
      ? { code: 'dependency', text: `It needs ${one.requested}, which is off.`, fix: `Turn ${one.requested} on.` }
      : { code: 'dependency', text: `It needs ${one.requested}, which is not installed.`, fix: `Install ${one.requested}.` }),
    ...(notCarried?.length ? [{ code: 'not-carried' as const, text: `Not carried to any engine: ${notCarried.join('; ')}.` }] : []),
    ...connectors.filter((one) => one.from === `plugin:${id}`).flatMap((one) =>
      one.problems.map((problem) => ({ ...problem, text: `Connector ${one.name}: ${problem.text}` }))),
  ]
}

export function pluginItems(files: readonly PluginFiles[], around: PluginSurroundings): ExtensionItem[] {
  const engines = Object.keys(around.server.report?.versions.engines ?? {}) as AgentEngineId[]
  return files.map((file): ExtensionItem => {
    const { id, plugin } = file
    const enabled = around.running.some(({ key }) => key === id)
    const reported = reportedPlugin(around.server, id, enabled)
    const { commands, skills, mcpServers, lspServers } = plugin.counts
    const other = plugin.enabled && !enabled ? around.running.find(({ name }) => name === plugin.name) : undefined
    return {
      id: `plugin/${id}`, kind: 'plugin', name: plugin.name, from: 'user', enabled,
      ...(plugin.description ? { description: plugin.description } : {}),
      ...(plugin.version === 'unknown' ? {} : { version: plugin.version }),
      ...(plugin.repository ? { repository: plugin.repository } : {}),
      contents: plugin.counts,
      ...pluginEngines(reported, engines, commands + skills + mcpServers + lspServers),
      problems: [
        ...(plugin.isCached ? [] : [{ code: 'files-missing' as const, text: 'Its files are not on this computer.', fix: 'Install it again.' }]),
        ...(other ? [{ code: 'same-name' as const, text: `It does not run: ${other.key} has the same name.`, fix: 'Turn one of them off.' }] : []),
        ...(enabled ? problemsOf(file, reported, around) : []),
      ],
    }
  })
}
