// The open tabs, which of them is shown, and what the views are told of both.
import type { BrowserWindow } from '@kaminide/host-compat'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { TabInfo } from '../../shared/types'
import { hostOrder } from '../host-generation'
import { tabInfo, type Tab } from './tab'

// seq orders decisions. choice is the last shell click they have processed.
// Only the direct answer can acknowledge a painted native session.
type Selection = { session?: string; choice: number }

export class OpenTabs {
  nativeSessions?: ReadonlyMap<string, string>
  /** What the program calls each of its sessions. */
  nativeNames?: () => ReadonlyMap<string, string>
  readonly byId = new Map<string, Tab>()
  activeId: string | null = null
  // Monotonic switch sequence. Every `tab:switched` carries the seq at which it
  // was emitted; the webview keeps the highest it has seen and rejects any lower
  // one. Without it a late switch to a session the user had already left could
  // win across the fork-IPC boundary and render the wrong conversation. Assigned
  // here because the extension consumes host activeChange events in order, so seq
  // order == intent order regardless of how the IPC frames race downstream.
  private selection?: Selection
  private last: { tabId: string | null; seq: number; receipt?: Selection } = { tabId: null, seq: 0 }
  private readonly generation = hostOrder()
  /** Numbers every list a view is sent: a view takes the newest one, whether
   *  it came as a change event or as the snapshot it asked for. */
  private listRevision = 0
  // The highest "#n" label given or restored. Labels count across folders: the
  // native session strip lists every open chat, and per-folder numbers showed
  // two "#1".
  private labelCounter = 0
  private readonly listeners = new Set<() => void>()

  constructor(readonly window: BrowserWindow) {}

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private announce(): void {
    for (const listener of this.listeners) listener()
  }

  /** A label no open tab has: the restored one while free, else the next "#n". */
  labelFor(restored?: string): string {
    const taken = new Set([...this.byId.values()].map((tab) => tab.label))
    const numbered = restored?.match(/^#(\d+)$/)
    if (numbered) this.labelCounter = Math.max(this.labelCounter, Number(numbered[1]))
    if (restored && !taken.has(restored)) return restored
    let label: string
    do label = `#${++this.labelCounter}`
    while (taken.has(label))
    return label
  }

  /** Tabs with a page of their own on screen, whichever is the active one. */
  private readonly beside = new Set<string>()

  isBeside(tabId: string): boolean {
    return this.beside.has(tabId)
  }

  /** Whether the transcript of the tab is drawn somewhere. */
  isDrawn(tabId: string): boolean {
    return tabId === this.activeId || this.beside.has(tabId)
  }

  /** The tab becomes the active one, whose transcript is drawn. */
  show(tab: Tab): void {
    const previous = this.activeId
    this.activeId = tab.id
    if (previous && !this.isDrawn(previous)) this.byId.get(previous)?.connection.setRendererMuted(true)
    tab.connection.setRendererMuted(false)
  }

  /** A page of this one tab is on screen now, or no longer. */
  showBeside(tabId: string, shown: boolean): void {
    if (shown === this.beside.has(tabId)) return
    const drawn = this.isDrawn(tabId)
    if (shown) this.beside.add(tabId)
    else this.beside.delete(tabId)
    if (drawn !== this.isDrawn(tabId)) this.byId.get(tabId)?.connection.setRendererMuted(drawn)
  }

  reset(): void {
    this.byId.clear()
    this.activeId = null
    this.last = { tabId: null, seq: this.last.seq }
  }

  /** One synchronous activation, including the first switch of a newly opened tab. */
  selecting(selection: Selection, show: () => void): void {
    const previous = this.selection
    this.selection = selection
    try { show() } finally { this.selection = previous }
  }

  /** A revealed page must learn the same choice as one that heard it live. */
  lastSwitch() {
    return { ...this.last, generation: this.generation }
  }

  tellSwitched(tabId: string | null, request?: string): void {
    const seq = this.last.seq + 1
    const through = this.last.receipt?.choice
    const settled = this.selection ?? (through ? { choice: through } : undefined)
    this.last = { tabId, seq, ...(settled && { receipt: settled }) }
    const receipt = request ? { request } : settled
    emitPageEvent(this.window.webContents, 'tab:switched', tabId, seq, this.generation, ...(receipt ? [receipt] as const : []))
    this.announce()
  }

  /** The tab as the views are told of it: with its session in the program and the name that has there. */
  info(tab: Tab, names = this.nativeNames?.()): TabInfo {
    const info = tabInfo(tab)
    const session = this.nativeSessions?.get(tab.id)
    if (session) info.nativeSessionId = session
    const name = session && names?.get(session)
    if (name) info.name = name
    return info
  }

  list(): TabInfo[] {
    const names = this.nativeNames?.()
    return Array.from(this.byId.values(), tab => this.info(tab, names))
  }

  /** The whole list with its revision (tab:list-snapshot). */
  snapshot(): { revision: number; generation: number; tabs: TabInfo[] } {
    return { revision: this.listRevision, generation: this.generation, tabs: this.list() }
  }

  /** Lists asked for inside one step, told when it ends. A chat's first engine switch
   *  names the new conversation before the new engine: a list in between showed the engine
   *  the chat had left, and a message written then was addressed to it. */
  private steps = 0
  private owed = false

  oneStep(act: () => void): void {
    this.steps++
    try {
      act()
    } finally {
      if (--this.steps === 0 && this.owed) this.tellListChanged()
    }
  }

  tellListChanged(): void {
    this.owed = this.steps > 0
    if (this.owed) return
    this.announce()
    this.listRevision++
    if (this.window.isDestroyed()) return
    emitPageEvent(this.window.webContents, 'tab:list-changed', this.list(), this.listRevision, this.generation)
  }
}
