import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
import { ViewResync } from './view-resync'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Chat pages of one chat each, and side panels of the active one. */
function stand() {
  const ran: unknown[][] = []
  const host = {
    isChat: (view: unknown) => String(view).startsWith('chat'),
    getTabManager: () => ({ activeSwitch: () => ({ tabId: 'active' }) }),
    byChat: (views: string[]) => {
      const groups = new Map<string | undefined, string[]>()
      for (const view of views) {
        const chat = view.startsWith('chat') ? view : undefined
        groups.set(chat, [...groups.get(chat) ?? [], view])
      }
      return groups
    },
    runResync: (views: unknown[]) => { ran.push(views) },
  }
  const resync = new ViewResync(host as never)
  return { ran, ask: (views: string[], shown?: boolean) => { resync.request(views as never, shown) } }
}

it('a chat that has come on the screen waits for nobody, each asked for once', () => {
  const f = stand()
  for (let i = 0; i < 12; i++) f.ask([`chat-${i}`], true)
  expect(f.ran).toEqual(Array.from({ length: 12 }, (_, i) => [`chat-${i}`]))
  vi.advanceTimersByTime(1000)
  expect(f.ran).toHaveLength(12)
})

it('the side panels, and every repeat, still share one replay', () => {
  const f = stand()
  f.ask(['agents'], true); f.ask(['plan'], true); f.ask(['chat-a']); f.ask(['chat-a'])
  expect(f.ran).toEqual([])
  vi.advanceTimersByTime(300)
  expect(f.ran).toEqual([['agents', 'plan'], ['chat-a']])
})