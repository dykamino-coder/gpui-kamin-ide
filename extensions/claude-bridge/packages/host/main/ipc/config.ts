import { ipcMain, type IpcMainEvent } from '@kaminide/host-compat'
import os from 'os'
import { forStorage, forTabs } from '../config/reading-layout'
import type { ConfigStore } from '../config/store'
import type { TabManager } from '../tab-manager'
import { spawnToast } from '../notifications/toast-window'
import type { ConnectionConfig } from '../../shared/types'

export interface ConfigIpcContext {
  configStore: ConfigStore
  getTabManager: () => TabManager | null
  getUserCwd: () => string | null
}

// Pages can issue a read on the same socket without awaiting the previous
// invoke. Only the matching preference waits. Internal chat reads stay sync.
function orderedRead<T>(read: () => T) {
  let pending: Promise<unknown> | undefined
  return {
    track<P extends Promise<unknown> | undefined>(save: P): P {
      pending = save
      const clear = () => { if (pending === save) pending = undefined }
      void save?.then(clear, clear)
      return save
    },
    read: async () => {
      if (pending && await pending === false) throw new Error('Could not save settings')
      return read()
    },
  }
}

export function registerConfigIPC(ctx: ConfigIpcContext): void {
  const connection = orderedRead(() => ctx.configStore.get())
  ipcMain.handle('get-config', connection.read)
  // Standing instructions, per token — appended to (never replacing) the
  // technical system prompt. Kept out of `config` so a token switch can't carry
  // one workspace's prompt into another.
  const prompt = orderedRead(() => ctx.configStore.getBasePrompt())
  ipcMain.handle('base-prompt:get', prompt.read)
  ipcMain.handle('base-prompt:set', async (_e: unknown, text: string) => {
    const saved = await prompt.track(ctx.configStore.setBasePrompt(text))
    const tm = ctx.getTabManager()
    if (tm) {
      for (const info of tm.listTabs()) {
        tm.getConnection(info.id)?.updateBasePrompt()
      }
    }
    return saved
  })
  // Token change: the in-memory tabs belong to the previous token's server-side
  // sessions. Close them so the sidebar reflects the new scope (its own
  // `savedSessions` and whatever the server can restore).
  ctx.configStore.onDidChange((config, previous) => {
    if (previous?.token && config?.token && previous.token !== config.token) ctx.getTabManager()?.closeAllTabs()
  })
  ipcMain.handle('set-config', (_event: unknown, config: ConnectionConfig) => connection.track(ctx.configStore.set(config)))

  // Layout persistence (sidebar width, etc.) — written through ConfigStore.
  const layout = orderedRead(() => forTabs(ctx.configStore.getLayout(), ctx.getTabManager()?.listTabs() ?? [], true))
  ipcMain.handle('layout:get', layout.read)
  ipcMain.on('layout:set', (_event: IpcMainEvent, patch: Record<string, unknown>) => {
    layout.track(ctx.configStore.setLayout(forStorage(patch ?? {}, id => ctx.getTabManager()?.getTab(id))))
  })

  // Notification preferences — which background toasts we spawn.
  const notifications = orderedRead(() => ctx.configStore.getNotifications())
  ipcMain.handle('notifications:get', notifications.read)
  ipcMain.on('notifications:set', (_event: IpcMainEvent, patch: Record<string, unknown>) => {
    notifications.track(ctx.configStore.setNotifications(patch as Partial<import('../config/store').NotificationsConfig>))
  })
  // Test button: spawn a demo finished-toast immediately, bypassing both the
  // "main window is focused" and the "enabled" gates.
  // `tabId` makes the demo belong to a real chat, so it follows that tab's
  // lifetime like every chat notice; without it the demo owns a dummy tab.
  ipcMain.handle('notifications:test', (_event, variant?: 'single' | 'burst' | 'sticky', tabId?: string) => {
    const mode = variant ?? 'single'
    const owner = typeof tabId === 'string' && tabId ? tabId : 'test'
    const force = { bypassFocusGate: true, bypassEnabledGate: true }
    if (mode === 'single') {
      spawnToast(
        {
          kind: 'finished',
          tabId: owner,
          title: 'Test notification',
          message: 'If you can see this, background toasts work.',
        },
        force,
      )
    } else if (mode === 'sticky') {
      spawnToast(
        {
          kind: 'question',
          tabId: owner,
          requestId: `test-${Date.now()}`,
          title: 'Sticky test',
          message: 'This toast only goes away when you close it manually.',
          sticky: true,
        },
        force,
      )
    } else {
      for (let i = 1; i <= 10; i++) {
        const sticky = i % 3 === 0
        spawnToast(
          {
            kind: sticky ? 'question' : 'finished',
            tabId: `test-${i}`,
            requestId: sticky ? `test-burst-${Date.now()}-${i}` : undefined,
            title: `${sticky ? 'Sticky' : 'Auto'} #${i}`,
            message: `Burst message ${i}/10. ${sticky ? 'Close me manually.' : 'Auto-dismiss in 8s.'}`,
            sticky,
          },
          force,
        )
      }
    }
    return { ok: true }
  })

  ipcMain.handle('get-cwd', () => ctx.getUserCwd())

  // Suggested token name: "<domain>/<user>" — used by the first-run gate modal
  // so the user doesn't have to invent a name.
  ipcMain.handle('get-machine-id', () => {
    const env = process.env
    const user = env.USER || env.USERNAME || os.userInfo().username || 'user'
    const domain = env.USERDOMAIN || env.COMPUTERNAME || os.hostname() || 'local'
    return `${domain}\\${user}`.replace(/[^A-Za-z0-9._\-\\]/g, '-')
  })
}
