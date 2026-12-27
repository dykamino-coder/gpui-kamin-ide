// A process which takes its plugin directories at launch owns that generation
// until it sleeps. A publication can land between linking the files and
// registering the process, so include launches in that short interval.
import type { PtySession } from '../types/pty'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import { sessionPolicyChanged } from './session-use'

interface LaunchPlugins {
  owner: string
  cwd?: string
  id: string
  loaded: string
  pending: boolean
}
const starting = new Set<LaunchPlugins>()
const installed = new WeakMap<PtySession, LaunchPlugins>()

export async function launchWithPlugins(driver: EngineDriver, launch: EngineLaunch) {
  const { bearerHash: owner, cwd } = launch.config
  if (!owner || !driver.userConfiguration?.pluginsAtLaunch) return driver.launch(launch)
  let plugins: LaunchPlugins | undefined
  launch.pluginsLinked = (loaded) => {
    plugins = { owner, cwd, id: launch.sessionId, loaded, pending: false }
    starting.add(plugins)
  }
  try {
    const session = await driver.launch(launch)
    if (plugins) {
      installed.set(session, plugins)
      if (plugins.pending) sessionPolicyChanged(session.id)
    }
    return session
  } finally {
    if (plugins) starting.delete(plugins)
  }
}

export function pluginsPending(session: PtySession): boolean {
  return installed.get(session)?.pending === true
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
  const pending = item.loaded !== published
  if (pending === item.pending) return
  item.pending = pending
  sessionPolicyChanged(item.id)
}
