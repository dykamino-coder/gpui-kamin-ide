import * as kaminide from 'kaminide'
import type { BridgeHost } from './bridge-host'
import { readBridgeMeta } from './agent-session'
import { NativeTitleSync, type NativeTitle } from './native-title-sync'

/** A name the person typed in the IDE is the chat's title on the server. Any
 *  other IDE name is the IDE's automatic "Session N" or the server's own title
 *  echoed back, and is never sent: it would outrank the first prompt and the
 *  engine's title. The names of an earlier run go when the first chat connects:
 *  the first `fetch` loads all of undici, and the pages of the IDE wait for that. */
export function installNativeSessionTitles(host: BridgeHost): { dispose(): void } {
  const sync = new NativeTitleSync()
  const update = (): void => {
    const names = kaminide.sessions.all.flatMap((session): NativeTitle[] => {
      const id = readBridgeMeta(session.metadata)?.conversationId
      if (!id || session.metadata?.nameSetByUser !== true || !session.name.trim()) return []
      return [{ id, title: session.name.slice(0, 256), source: 'custom' }]
    })
    sync.update(host.getConfigStore().get(), names)
  }
  const changed = kaminide.sessions.onDidChangeSessions(update)
  const hooks = host.getTabManager().hooks
  const previous = hooks.onStatus
  const status: typeof previous = (...args) => { previous?.(...args); if (args[1] === 'connected') update() }
  hooks.onStatus = status
  const stopConfig = host.getConfigStore().onDidChange(update)
  return { dispose() {
    changed.dispose()
    stopConfig()
    if (hooks.onStatus === status) hooks.onStatus = previous
    sync.dispose()
  } }
}
