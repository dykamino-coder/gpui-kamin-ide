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
export function frameOfChat(frame: HostFrame, page: OneChat, isChat: (id: string) => boolean): HostFrame | undefined {
  if (frame.kind !== 'event' || !Array.isArray(frame.args)) return frame
  const chat = page.chat()
  const args = frame.args as unknown[]
  const [first] = args
  switch (frame.channel) {
    // Списки и вход принадлежат аккаунту. Ответ приходит с id чата, давшего сокет.
    case 'agent-preferences':
    case 'engine-models':
    case 'codex-models':
      return chat && typeof first === 'string' && (first === chat || page.sameAccount?.(chat, first)) ? frame : undefined
    // Which chat the window has in front is no matter of this page.
    case 'pty-output':
    case 'editor-selection': return first === chat ? frame : undefined
    case 'tab:switched': return undefined
    case 'tab:list-changed': return { ...frame, args: [only(first, page), ...args.slice(1)] } as HostFrame
    case 'tab:created': return (first as Listed | undefined)?.id === chat ? frame : undefined
    case 'tab:closed': return first === chat ? frame : undefined
  }
  return typeof first === 'string' && first !== chat && isChat(first) ? undefined : frame
}

/** A page that shows one chat for good; `name`: what the program calls the chat. */
export interface OneChat {
  chat: () => string | undefined
  name?: () => string | undefined
  editor?: () => NonNullable<StartState['editor']>['selection']
  front?: () => boolean
  sameAccount?: (a: string, b: string) => boolean
}
type Page = { one?: OneChat } | undefined

/** The answer of a call that tells of all chats, as the page may have it. */
export function answerOfChat(page: Page, channel: string, result: unknown): unknown {
  if (!page?.one) return result
  const { one } = page
  const chat = one.chat()
  switch (channel) {
    case 'view:start': {
      const { activeSwitch: _, ...start } = result as StartState
      const editor = chat && one.editor ? { tabId: chat, selection: one.editor() } : undefined
      return { ...start, editor, tabs: only(start.tabs, one), persisted: [], activeTabId: chat ?? null, one: place(one),
        working: start.working?.filter(id => id === chat) }
    }
    case 'tab:list': return only(result, one)
    case 'tab:list-snapshot': return { ...result as object, tabs: only((result as { tabs?: unknown }).tabs, one) }
    case 'get-editor-selection': return chat && (result as { tabId?: string } | null)?.tabId === chat ? result : null
    case 'tab:get-active': return chat ?? null
    // The pins and the order are the window's, as in `view:start`.
    case 'tabs:restore-state': return []
  }
  return result
}

/** `chat:bound` tells what the page that follows the active chat shows. */
const OF_THE_WINDOW: ReadonlySet<string> = new Set(['tabs:save-state', 'tab:switch', 'chat:bound'])

/** What such a page must not do: the list of the open chats and the one in front
 *  are the window's, and the page knows one chat. The answer it gets instead;
 *  undefined: it may. */
export function refusedToChat(page: Page, channel: string | undefined): { ok: true } | undefined {
  return page?.one && OF_THE_WINDOW.has(channel ?? '') ? { ok: true } : undefined
}

/** The page shows this chat now: its session has got another tab. */
export function tellChat(host: Pick<PageHost, 'getTabManager' | 'sendTo'>, view: vscode.Webview, page: OneChat): void {
  tellName(host, view, page)
  void host.sendTo(view, pageEventFrame('tab:switched', page.chat() ?? null) as HostFrame)
}

/** The list as it is, with the name the program gives the chat now. */
export function tellName(host: Pick<PageHost, 'getTabManager' | 'sendTo'>, view: vscode.Webview, page: OneChat): void {
  const { tabs, revision, generation } = host.getTabManager().tabListSnapshot()
  void host.sendTo(view, pageEventFrame('tab:list-changed', only(tabs, page) as typeof tabs, revision, generation) as HostFrame)
}

const place = (page: OneChat) => ({ name: page.name?.() ?? '', front: page.front?.() ?? true })

/** One page of all asks what concerns the whole program: the token, the things
 *  to bring, the hooks that wait. It is the page of the chosen chat. */
export function tellPlace(host: Pick<PageHost, 'sendTo'>, view: vscode.Webview, page: OneChat): void {
  void host.sendTo(view, pageEventFrame('page:one', place(page)) as HostFrame)
}

function only(list: unknown, page: OneChat): Listed[] {
  const [chat, name] = [page.chat(), page.name?.()]
  return Array.isArray(list) ? (list as Listed[]).filter(({ id }) => id === chat).map(tab => name ? { ...tab, name } : tab) : []
}