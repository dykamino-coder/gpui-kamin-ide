// Plugin monitors: programs a plugin keeps running beside a chat. Those declared
// `always` start with the chat's session, the others when a skill first runs.
// Their output goes to the page and, coalesced, to the chat's model.
import type { MonitorLine } from '@kamin/bridge-contracts/monitor-log'
import { readEffectivePluginManifest } from './plugins/effective-manifest'
import { listEnabledInstalledPlugins, type InstalledPlugin } from './plugins/enabled'
import { isMonitorTrigger, monitorDeclarations, monitorTrigger, type MonitorDeclaration } from './plugins/monitors/declarations'
import { PluginMonitor, type MonitorContext } from './plugins/monitors/monitor'
import { broadcast } from './plugins/monitors/page'
import { errorText } from '@kamin/bridge-contracts/error-text'

async function declaredBy(plugin: InstalledPlugin): Promise<MonitorDeclaration[]> {
  const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
  return monitorDeclarations(plugin.installPath, manifest)
}

/** The monitors of one chat. */
class TabMonitors {
  readonly running = new Map<string, PluginMonitor>()
  /** What the chat runs with now; none while it is stopped. Plugins are read
   *  asynchronously: a read that finds another context here is out of date. */
  private context: MonitorContext | undefined
  private stopping: Promise<void> = Promise.resolve()

  constructor(private readonly tabId: string) {}

  get idle(): boolean {
    return !this.context && !this.running.size
  }

  async start(context: MonitorContext): Promise<string[]> {
    this.context = context
    // A restart follows the stop at once, and a program that is still ending holds its id.
    await this.stopping
    const started: string[] = []
    if (this.context !== context) return started
    for (const plugin of await listEnabledInstalledPlugins()) {
      const declared = await declaredBy(plugin)
      if (this.context !== context) break
      for (const monitor of declared) if (monitor.when === 'always') started.push(...this.launch(plugin, monitor, context))
    }
    return started
  }

  async trigger(command: string, payload: Record<string, unknown>, sourcePluginId: string | undefined): Promise<void> {
    const { context } = this
    const wanted = monitorTrigger(command, payload)
    if (!context || !wanted || wanted.pluginId !== sourcePluginId) return
    await this.stopping
    const plugin = (await listEnabledInstalledPlugins()).find(({ key }) => key === sourcePluginId)
    const declared = plugin && (await declaredBy(plugin)).find(wanted.starts)
    if (declared && this.context === context) this.launch(plugin, declared, context)
  }

  /** Settles once every process has ended, or would not. */
  stop(): Promise<void> {
    this.context = undefined
    const ends = [...this.running.values()].map(async (monitor) => {
      if (!monitor.ending && (await monitor.stop())) this.running.delete(monitor.id)
    })
    // Carry only completion across restarts. The result array includes the
    // previous stop and would keep the whole history alive for this tab.
    this.stopping = Promise.all([this.stopping, ...ends]).then(() => {})
    return this.stopping
  }

  private launch(plugin: InstalledPlugin, declared: MonitorDeclaration, context: MonitorContext): string[] {
    const id = `${this.tabId}/${plugin.key}/${declared.name}`
    if (this.running.has(id)) return []
    let monitor: PluginMonitor
    try {
      monitor = new PluginMonitor(id, this.tabId, plugin, declared, context)
    } catch (thrown) {
      const error = errorText(thrown)
      console.warn(`[plugin-monitor] Cannot start ${plugin.key}/${declared.name}: ${error}`)
      broadcast('monitor:error', { tabId: this.tabId, pluginId: plugin.key, monitorName: declared.name, error })
      return []
    }
    this.running.set(id, monitor)
    monitor.start()
    return [id]
  }
}

const tabs = new Map<string, TabMonitors>()
const all = () => [...tabs.values()].flatMap((tab) => [...tab.running.values()])

/** Starts the chat's `always` monitors; the ids of those it started. */
export function startMonitorsForTab(
  tabId: string,
  projectCwd?: string,
  notifyClaude?: MonitorContext['notifyClaude'],
): Promise<string[]> {
  const tab = tabs.get(tabId) ?? new TabMonitors(tabId)
  tabs.set(tabId, tab)
  return tab.start({ projectCwd, notifyClaude })
}

/** Stops every monitor of a chat. Each is reported stopped only once its
 *  process tree has exited; one that would not stop stays listed with an error. */
export async function stopMonitorsForTab(tabId: string): Promise<void> {
  const tab = tabs.get(tabId)
  await tab?.stop()
  if (tab?.idle && tabs.get(tabId) === tab) tabs.delete(tabId)
}

/** Whether a hook's command was a monitor's trigger, which never runs in a shell. */
export async function handleMonitorTriggerCommand(
  tabId: string,
  command: string,
  payload: Record<string, unknown>,
  sourcePluginId?: string,
): Promise<boolean> {
  if (!isMonitorTrigger(command)) return false
  await tabs.get(tabId)?.trigger(command, payload, sourcePluginId)
  return true
}

export type MonitorSummary = ReturnType<PluginMonitor['summary']>

export function listMonitors(): MonitorSummary[] {
  return all().map((monitor) => monitor.summary())
}

/** The monitor's last lines, oldest first. */
export function getMonitorLog(id: string): MonitorLine[] {
  return all().find((monitor) => monitor.id === id)?.log.toArray() ?? []
}
