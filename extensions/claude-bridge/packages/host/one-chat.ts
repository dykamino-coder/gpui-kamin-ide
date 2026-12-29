// A page that shows one chat for good (the Zen mode puts every open chat on
// screen, each in a page of its own). It is given that chat and nothing of the
// others: the window has no second chat for it, so what is typed in it cannot
// go to one.
import type * as vscode from 'vscode'
import { pageEventFrame } from '@kamin/bridge-contracts/page-events'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { PageHost } from './page-host'
import type { StartState } from './shared/types'

type Listed = { id: string }

/** What a page of `chat` gets of a frame to every page; undefined: nothing. */
export function frameOfChat(frame: HostFrame, chat: string | undefined, isChat: (id: string) => boolean): HostFrame | undefined {
  if (frame.kind !== 'event' || !Array.isArray(frame.args)) return frame
  const args = frame.args as unknown[]
  const [first] = args
  switch (frame.channel) {
    // Which chat the window has in front is no matter of this page.
    case 'tab:switched': return undefined
    case 'tab:list-changed': return { ...frame, args: [only(first, chat), ...args.slice(1)] } as HostFrame
    case 'tab:created': return (first as Listed | undefined)?.id === chat ? frame : undefined
    case 'tab:closed': return first === chat ? frame : undefined
  }
  return typeof first === 'string' && first !== chat && isChat(first) ? undefined : frame
}

/** A page as this file knows it; `chat`: it shows one for good. */
type Page = { chat?: () => string | undefined } | undefined

/** The answer of a call that tells of all chats, as the page may have it. */
export function answerOfChat(page: Page, channel: string, result: unknown): unknown {
  if (!page?.chat) return result
  const chat = page.chat()
  switch (channel) {
    case 'view:start': {
      const { activeSwitch: _, ...start } = result as StartState
      return { ...start, tabs: only(start.tabs, chat), persisted: [], activeTabId: chat ?? null }
    }
    case 'tab:list': return only(result, chat)
    case 'tab:list-snapshot': return { ...result as object, tabs: only((result as { tabs?: unknown }).tabs, chat) }
    case 'tab:get-active': return chat ?? null
  }
  return result
}

/** `chat:bound` tells what the page that follows the active chat shows. */
const OF_THE_WINDOW: ReadonlySet<string> = new Set(['tabs:save-state', 'tab:switch', 'chat:bound'])

/** What such a page must not do: the list of the open chats and the one in front
 *  are the window's, and the page knows one chat. The answer it gets instead;
 *  undefined: it may. */
export function refusedToChat(page: Page, channel: string | undefined): { ok: true } | undefined {
  return page?.chat && OF_THE_WINDOW.has(channel ?? '') ? { ok: true } : undefined
}

/** The page shows this chat now: its session has got another tab. */
export function tellChat(host: Pick<PageHost, 'getTabManager' | 'sendTo'>, view: vscode.Webview, chat: string): void {
  const { tabs, revision, generation } = host.getTabManager().tabListSnapshot()
  void host.sendTo(view, pageEventFrame('tab:list-changed', only(tabs, chat) as typeof tabs, revision, generation) as HostFrame)
  void host.sendTo(view, pageEventFrame('tab:switched', chat) as HostFrame)
}

function only(list: unknown, chat: string | undefined): Listed[] {
  return Array.isArray(list) ? (list as Listed[]).filter(({ id }) => id === chat) : []
}