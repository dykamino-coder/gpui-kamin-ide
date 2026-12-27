// Track what the process has loaded until it sleeps or reloads at idle.
// A publication can land between linking the files and registering the
// process, so include launches in that short interval.
import type { PtySession } from '../types/pty'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import { sessionPolicyChanged } from './session-use'

interface LaunchPlugins {
  owner: string
  cwd?: string
  id: string
  loaded: string
  published: string
  restart: boolean
}
const starting = new Set<LaunchPlugins>()
const installed = new WeakMap<PtySession, LaunchPlugins>()

export async function launchWithPlugins(driver: EngineDriver, launch: EngineLaunch) {
  const { bearerHash: owner, cwd } = launch.config
  const { pluginsAtLaunch: restart = false, applyAtIdle } = driver.userConfiguration ?? {}
  if (!owner || !(restart || applyAtIdle)) return driver.launch(launch)
  let plugins: LaunchPlugins | undefined
  launch.pluginsLinked = (loaded) => {
    plugins = { owner, cwd, id: launch.sessionId, loaded, published: loaded, restart }
    starting.add(plugins)
  }
  try {
    const session = await driver.launch(launch)
    if (plugins) {
      installed.set(session, plugins)
      if (plugins.loaded !== plugins.published) sessionPolicyChanged(session.id)
    }
    return session
  } finally {
    if (plugins) starting.delete(plugins)
  }
}

export function pluginsPending(session: PtySession): boolean {
  const item = installed.get(session)
  return !!item?.restart && item.loaded !== item.published
}

export function pluginReloadPending(session: PtySession): boolean {
  const item = installed.get(session)
  return !!item && !item.restart && item.loaded !== item.published
}

/** A newer upload can replace a queued reload. Acknowledge only the inputs
 *  captured for this request, after the CLI accepted it or needs no command. */
export function pluginReloadReceipt(session: PtySession) {
  const item = installed.get(session)
  if (!item || item.restart) return
  const { published } = item
  return () => {
    if (item.loaded === published) return
    item.loaded = published
    sessionPolicyChanged(item.id)
  }
}

/** Called under the same lock as pluginsLinked. Keep the last choice only,
 *  including a return to the set already in use. */
export function pluginConsumers(owner: string, project: string | undefined, sessions: Iterable<PtySession>) {
  const consumers = new Set(starting)
  for (const session of sessions) {
    const plugins = installed.get(session)
    if (plugins) consumers.add(plugins)
  }
  return [...consumers].filter((item) => item.owner === owner && (!project || item.cwd === project))
}

export function comparePlugins(item: LaunchPlugins, published: string): void {
  if (item.published === published) return
  item.published = published
  sessionPolicyChanged(item.id)
}
