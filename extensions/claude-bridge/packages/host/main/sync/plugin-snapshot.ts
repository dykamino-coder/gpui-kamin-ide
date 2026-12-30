import path from 'path'
import { createResourceBudget, type ResourceBudget } from '@kamin/bridge-contracts/component-limits'
import type { SyncPluginData } from '@kamin/bridge-contracts/sync-types'
import { pluginSkillRefs, readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { collectPluginHooks } from '../plugins/hook-declarations'
import { buildMonitorTriggerHooks } from '../plugins/monitors/declarations'
import { attachSkillResources, skippedComponent } from './component-resources'
import { orderedFiles } from './component-walk'
import { addDeclaredCommands, collectComponentFiles, loadNonSensitiveOptions } from './plugin-components'
import { manifestPathRefs, readText } from './plugin-files'
import { approvedPluginHooks, rewritePluginMcpMatchers } from './plugin-hooks'
import { collectPluginModuleTree } from './plugin-modules'

function proxyManifest(manifest: Record<string, unknown>, fallbackName: string): Record<string, unknown> {
  // `types` is the contract of a hooks module, which does run in the CLI.
  const allowed = [
    'name',
    'displayName',
    'version',
    'description',
    'author',
    'homepage',
    'repository',
    'license',
    'keywords',
    'types',
  ]
  const out: Record<string, unknown> = { name: typeof manifest.name === 'string' ? manifest.name : fallbackName }
  for (const key of allowed) {
    if (key in manifest && manifest[key] !== undefined) out[key] = manifest[key]
  }
  // Executable declarations are intentionally omitted. The bridge runs them
  // on the user's host; loading them natively would execute inside the Linux
  // container against paths that do not exist there.
  return out
}

export async function buildPluginSnapshots(
  cwd?: string,
  budget: ResourceBudget = createResourceBudget(),
  localSkills?: Promise<unknown>,
): Promise<Record<string, SyncPluginData>> {
  const plugins = await listEnabledInstalledPlugins({ cwd })
  // Collect metadata concurrently. Reserve resources only for successful
  // plugins, after local skills and in enabled plugin order.
  const snapshots = await Promise.all(plugins.map(plugin =>
    snapshotPlugin(plugin).catch(error => skippedComponent(`plugin ${plugin.key}`, error))))
  await localSkills
  const ordered: Record<string, SyncPluginData> = {}
  for (const snapshot of snapshots) {
    if (!snapshot?.componentSources || Object.hasOwn(ordered, snapshot.id)) continue
    await attachSkillResources(snapshot.skills, snapshot.componentSources, budget)
    snapshot.componentSources = orderedFiles(snapshot.componentSources)
    ordered[snapshot.id] = snapshot
  }
  return ordered

  async function snapshotPlugin(plugin: (typeof plugins)[number]): Promise<SyncPluginData> {
      const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
      const options = loadNonSensitiveOptions(plugin.key, manifest)

      const skillsRefs = await pluginSkillRefs(plugin.installPath, manifest)

      // Per Claude's merge contract commands/agents/outputStyles/themes replace
      // their default directory when explicitly declared; skills add to default.
      const commandsRefs = manifest.commands !== undefined ? manifestPathRefs(manifest.commands) : ['commands']
      const agentsRefs = manifest.agents !== undefined ? manifestPathRefs(manifest.agents) : ['agents']
      const outputStyleRefs =
        manifest.outputStyles !== undefined ? manifestPathRefs(manifest.outputStyles) : ['output-styles']
      const experimental =
        manifest.experimental && typeof manifest.experimental === 'object' && !Array.isArray(manifest.experimental)
          ? (manifest.experimental as Record<string, unknown>)
          : {}
      const themeSpec = experimental.themes ?? manifest.themes
      const themeRefs = themeSpec !== undefined ? manifestPathRefs(themeSpec) : ['themes']

      const workflowRefs = manifest.workflows !== undefined ? manifestPathRefs(manifest.workflows) : ['workflows']

      const componentSources: Record<string, string> = {}
      const [
        skills,
        agents,
        commands,
        workflows,
        outputStyles,
        themes,
        monitorHooks,
        settings,
        moduleTree,
        rules,
      ] = await Promise.all([
        collectComponentFiles(plugin.installPath, skillsRefs, 'skills', options, componentSources),
        collectComponentFiles(plugin.installPath, agentsRefs, 'agents', options),
        collectComponentFiles(plugin.installPath, commandsRefs, 'commands', options, componentSources),
        collectComponentFiles(plugin.installPath, workflowRefs, 'workflows', options),
        collectComponentFiles(plugin.installPath, outputStyleRefs, 'outputStyles', options),
        collectComponentFiles(plugin.installPath, themeRefs, 'themes', options),
        buildMonitorTriggerHooks(plugin.installPath, manifest, plugin.key),
        readText(path.join(plugin.installPath, 'settings.json')),
        collectPluginModuleTree(plugin.installPath, manifest, (reason) => {
          console.warn(`[sync] Hooks modules of plugin ${plugin.key} are not synced: ${reason}`)
        }),
        collectComponentFiles(plugin.installPath, ['rules'], 'rules', options),
      ])

      await addDeclaredCommands(plugin.installPath, manifest, options, commands, componentSources)
      const pluginName = plugin.name
      const approvedHooks = rewritePluginMcpMatchers(pluginName, await approvedPluginHooks(plugin, collectPluginHooks(plugin.installPath, manifest), cwd))
      for (const [event, matchers] of Object.entries(monitorHooks)) {
        approvedHooks[event] = [...(approvedHooks[event] ?? []), ...matchers]
      }
      return {
        id: plugin.key,
        name: pluginName,
        marketplace: plugin.marketplace,
        sourceRoot: plugin.installPath,
        componentSources,
        manifest: proxyManifest(manifest, plugin.name),
        skills,
        rules,
        agents,
        commands,
        workflows,
        outputStyles,
        themes,
        hooks: approvedHooks,
        settings,
        ...(moduleTree ?? {}),
      }
  }
}
