// The pages attached to a host: what each one is, which channels it draws, what
// it gets of a transcript, and whether it is still loading.
import type * as vscode from 'vscode'
import { projectForChat } from '@kamin/bridge-contracts/chat-preview'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { projectForTools } from '@kamin/bridge-client/transcript'
import { frameOfChat, type OneChat } from './one-chat'
import { CHAT_ONLY_CHANNELS, CUSTOMIZE_ONLY_CHANNELS, HEAVY_SESSION_CHANNELS, STREAMING_ONLY_CHANNELS } from './view-channels'

/** A webview's panel family. Mirrors the webview-side WebviewRole. */
export type WebviewRole = 'chat' | 'tools' | 'customize'

export interface ViewOptions {
  /** The page is still loading: it takes nothing until its first message
   *  (KaminIDE holds such posts unacknowledged against the panel's quota, and
   *  at start that refused everything after). */
  untilReady?: boolean
  /** Of the tools panels only Agents draws subagent transcripts. */
  agents?: boolean
  /** Keeps only the window of a chat it shows (the browser host's): what follows
   *  its start reply is that window, not the full replay. */
  windowed?: boolean
  /** A chat page that also shows the customize sections (the browser shell). */
  shell?: boolean
  /** Draws a chat's console (KaminIDE's Console panel). */
  console?: boolean
  /** Reads several frames in one message, and knows that a catch-up leaves out
   *  the messages that are over (the default). False: a browser page of an
   *  older version, until its sync says otherwise. */
  packs?: boolean
  /** Shows one chat for good, this one (one-chat.ts). */
  one?: OneChat
}

interface AttachedView extends ViewOptions {
  role: WebviewRole
  /** Still loading; `missed`: it was withheld a frame that a catch-up repeats. */
  loading?: { missed: boolean }
  /** The page takes its events, but another panel covers its chat. */
  chatCovered?: boolean
  /** В Zen та же страница продолжает получать историю во время показа консоли. */
  terminal?: string
}

export class AttachedViews {
  private readonly attached = new Map<vscode.Webview, AttachedView>()
  /** A transcript frame as each role gets it, made once for all its pages. */
  private readonly projected: Partial<Record<WebviewRole, WeakMap<object, HostFrame>>> = {}

  constructor(private readonly isChat: (id: string) => boolean = () => false) {}

  attach(view: vscode.Webview, role: WebviewRole, options: ViewOptions = {}): void {
    this.attached.set(view, { ...options, role, ...(options.untilReady ? { loading: { missed: false } } : {}) })
  }

  detach(view: vscode.Webview): void {
    this.attached.delete(view)
  }

  clear(): void {
    this.attached.clear()
  }

  all(): Iterable<vscode.Webview> {
    return this.attached.keys()
  }

  /** The pages that show the active chat; `uncovered`: where no other panel of the page covers it. */
  chats(uncovered = false): vscode.Webview[] {
    return [...this.attached].filter(([, page]) => page.role === 'chat' && !page.one && !(uncovered && page.chatCovered)).map(([view]) => view)
  }

  coverChat(view: vscode.Webview, covered: boolean): void {
    const page = this.attached.get(view)
    if (page) page.chatCovered = covered
  }

  has(view: vscode.Webview): boolean {
    return this.attached.has(view)
  }

  get(view: vscode.Webview): Readonly<AttachedView> | undefined {
    return this.attached.get(view)
  }

  /** Withheld from a page still loading: true. Remembers a miss a catch-up repeats. */
  withheld(view: vscode.Webview, resyncable: boolean): boolean {
    const loading = this.attached.get(view)?.loading
    if (!loading) return false
    loading.missed ||= resyncable
    return true
  }

  /** The page listens now. Whether it missed anything; undefined: it was not loading. */
  ready(view: vscode.Webview): { missed: boolean } | undefined {
    const page = this.attached.get(view)
    const loading = page?.loading
    if (page) page.loading = undefined
    return loading
  }

  /** Whether the page draws anything of this channel. The customize sections do
   *  not touch the conversation at all: sending them its streams cost a full
   *  structured clone per panel on the host thread, and each panel kept its own
   *  ~1 GB copy of the store. */
  renders(view: vscode.Webview, channel: string): boolean {
    const page = this.attached.get(view)
    if (!page) return false
    const { role } = page
    if (role === 'customize' && (HEAVY_SESSION_CHANNELS.has(channel) || CHAT_ONLY_CHANNELS.has(channel))) return false
    if (role === 'tools' && (STREAMING_ONLY_CHANNELS.has(channel) || CHAT_ONLY_CHANNELS.has(channel))) return false
    if (page.console && (channel.startsWith('jsonl-') || channel.startsWith('jsonl:'))) return false
    if (role === 'tools' && channel === 'jsonl-subagent-entries') return !!page.agents
    if (role !== 'customize' && CUSTOMIZE_ONLY_CHANNELS.has(channel)) return !!page.shell
    return true
  }

  readsPacks(view: vscode.Webview): boolean {
    return this.attached.get(view)?.packs !== false
  }

  saidPacks(view: vscode.Webview): void {
    const page = this.attached.get(view)
    if (page) page.packs = true
  }

  /** Запоздалые команды после перепривязки не должны попасть в другой PTY. */
  acceptsTerminal(view: vscode.Webview, channel: string, args: unknown[]): boolean {
    const page = this.attached.get(view)
    const [id, mark] = args
    // The old tab must be releasable even after the page has changed chats.
    if (channel === 'pty-visible')
      return mark === false || !!(page?.console || page?.shell || (page?.one && page.one.chat() === id))
    if (!page?.one) return true
    if (channel === 'pty-drawn' && mark === null) {
      if (page.terminal === id) page.terminal = undefined
      return true
    }
    if (channel !== 'pty-attach' && channel !== 'pty-input' && channel !== 'pty-resize' && channel !== 'pty-drawn') return true
    if (typeof id !== 'string' || id !== page.one.chat()) return false
    if (channel === 'pty-attach') page.terminal = id
    return channel !== 'pty-drawn' || page.terminal === id
  }

  drawsConsole(view: vscode.Webview): boolean {
    const page = this.attached.get(view)
    return !!page?.console || !!page?.shell || (!!page?.terminal && page.terminal === page.one?.chat())
  }

  /** The pages by the one chat they show; undefined: whichever is active. */
  byChat(views: readonly vscode.Webview[]): Map<string | undefined, vscode.Webview[]> {
    const groups = new Map<string | undefined, vscode.Webview[]>()
    for (const view of views) {
      const one = this.attached.get(view)?.one
      const id = one ? one.chat() ?? '' : undefined
      groups.set(id, [...groups.get(id) ?? [], view])
    }
    return groups
  }

  /** What the page gets of the frame; undefined: it is of a chat the page does
   *  not show. */
  meant(view: vscode.Webview, frame: HostFrame): HostFrame | undefined {
    const one = this.attached.get(view)?.one
    return one ? frameOfChat(frame, one, this.isChat) : frame
  }

  /** The frame with what the page's role draws of its transcript records. */
  shown(view: vscode.Webview, frame: HostFrame): HostFrame {
    if (frame.channel !== 'jsonl-entries' || !Array.isArray(frame.args) || !Array.isArray(frame.args[1])) return frame
    const role = this.attached.get(view)?.role ?? 'chat'
    const made = this.projected[role] ??= new WeakMap()
    const known = made.get(frame)
    if (known) return known
    const [id, rows, ...rest] = frame.args
    const entries = role === 'tools' ? projectForTools(rows) : projectForChat(rows)
    const shown = entries === rows ? frame : { ...frame, args: [id, entries, ...rest] }
    made.set(frame, shown)
    return shown
  }
}
