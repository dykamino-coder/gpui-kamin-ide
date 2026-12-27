// A project with its own list ignores user plugins, even when that list is
// empty. Compare only the directories that would be passed to a new process.
// Neither the order of plugins.json nor its host hook metadata is a launch input.
import { getAllSessions } from '../pty/session-core'
import { comparePlugins, pluginConsumers } from '../pty/session-plugin-change'
import { userConfigSnapshot } from '../pty/user-config-snapshot'
import crypto from 'node:crypto'

/** Resolve under the publication lock, before the atomic rename. A failed
 *  commit cannot change a chat. Each effective root is read at most once. */
export function preparePluginChange(owner: string, project: string | undefined, directory: string) {
  const consumers = pluginConsumers(owner, project, getAllSessions())
  if (!consumers.length) return
  const user = userConfigSnapshot(owner)
  const source = project ? { user: user.user, project: directory } : { user: directory }
  const root = userConfigSnapshot(owner, project, source).pluginRoot
  const affected = project
    ? consumers
    : consumers.filter(({ cwd }) => userConfigSnapshot(owner, cwd).pluginRoot === user.pluginRoot)
  if (!affected.length) return
  const digest = crypto.createHash('sha256')
  return {
    fromUser: root === user.pluginRoot,
    digest,
    apply() {
      const fingerprint = digest.digest('hex')
      for (const item of affected) comparePlugins(item, fingerprint)
    },
  }
}
