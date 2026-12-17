import * as kaminide from 'kaminide'
import { ipcMain } from '@kaminide/host-compat'
import type { BridgeHost } from './bridge-host'
import { readBridgeMeta } from './agent-session'
import { NativeTitleSync, type NativeTitle } from './native-title-sync'

/** Native saved session names, including user renames, are the title source. */
export function installNativeSessionTitles(host: BridgeHost): { dispose(): void } {
  const sync = new NativeTitleSync()
  const update = (): void => {
    const names = kaminide.sessions.all.flatMap((session): NativeTitle[] => {
      const id = readBridgeMeta(session.metadata)?.conversationId
      const source = session.metadata?.nameSetByUser === true ? 'custom' : 'saved'
      return id && session.name.trim() ? [{ id, title: session.name.slice(0, 256), source }] : []
    })
    sync.update(host.getConfigStore().get(), names)
  }
  const changed = kaminide.sessions.onDidChangeSessions(update)
  const hooks = host.getTabManager().hooks
  const previous = hooks.onStatus
  const status: typeof previous = (...args) => { previous?.(...args); if (args[1] === 'connected') update() }
  hooks.onStatus = status
  ipcMain.on('set-config', update)
  update()
  return { dispose() {
    changed.dispose()
    ipcMain.removeListener('set-config', update)
    if (hooks.onStatus === status) hooks.onStatus = previous
    sync.dispose()
  } }
}
