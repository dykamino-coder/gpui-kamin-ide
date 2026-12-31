//! Явное отключение принадлежит чату на этой учётной записи, а не окну или папке.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspaceScope } from '../../workspace-credentials'
import type { Tab } from './tab'

export class Disconnected {
  constructor(private readonly storage?: string) {}

  private file(tab: Tab): string | undefined {
    if (!this.storage) return
    const key = tab.conversationId ? 'conversation:' + tab.conversationId
      : 'chat:' + (tab.restoredKey ?? tab.chatRecord?.()?.chatKey ?? tab.id)
    const { serverUrl, token } = tab.config
    return join(this.storage, 'disconnected', workspaceScope(key, serverUrl ?? '', token ?? ''))
  }

  restore(tab: Tab): void {
    const file = this.file(tab)
    if (file && existsSync(file)) tab.waits = 'manual'
  }

  set(tab: Tab, manual: boolean): void {
    const changed = (tab.waits === 'manual') !== manual
    tab.waits = manual ? 'manual' : undefined
    if (!changed || !this.storage) return
    try {
      const file = this.file(tab)!
      if (manual) {
        mkdirSync(join(this.storage, 'disconnected'), { recursive: true })
        writeFileSync(file, '')
      } else rmSync(file, { force: true })
    } catch {
      console.warn('[Bridge] Could not save the connection choice for this chat')
    }
  }
}
