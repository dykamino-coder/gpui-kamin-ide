// The KaminIDE adapter of the Bridge host. The neutral core
// (@kamin/bridge-host/bridge-host) routes the pages' frames for every
// embedder; this adds what only KaminIDE has: its profile, the commands of its
// palette, the panels it opens, the status bar's server count, and the frames
// its shell gives again after a restart.
import type * as vscode from "vscode"
import { randomUUID } from 'node:crypto'
import { ipcMain } from "@kaminide/host-compat"
import { BridgeHost as BridgeHostCore, type BridgeHostOptions, type InboundMessage } from "@kamin/bridge-host/bridge-host"
import { USER_MACHINE_TRAITS, type HostTraits } from "@kamin/bridge-host/main/mcp/host-declaration"
import type { McpServerManager } from "@kamin/bridge-host/main/mcp/manager"
import { isModelSelection } from '@kamin/bridge-contracts/agent-preferences'
import type { SourceProgress } from '@kamin/bridge-contracts/extension-source'

export type { WebviewRole } from "@kamin/bridge-host/bridge-host"

/** Frames from before a restart that a repeat cannot change (see inbound()). */
const REPLAYABLE_CHANNELS = new Set<string>(["pty-submit-text", "workspace:draft:update"])

type KaminHostOptions = Omit<BridgeHostOptions, 'hostTraits' | 'ownMachine' | 'defaultProfile' | 'prepareConfig'> & {
  onOpenChat?: () => void
  onOpenPermissionConsole?: (tabId: string) => void
  onRegenerateTitle?: (tabId: string) => void
  /** How far the things of another program are on their way. */
  onTransfer?: (at: SourceProgress) => void
  /** What the embedding host is and has; defaults to the user's machine. */
  hostTraits?: HostTraits
}

export class BridgeHost extends BridgeHostCore {
  private readonly onRegenerateTitle: ((tabId: string) => void) | undefined
  private readonly onTransfer: ((at: SourceProgress) => void) | undefined

  constructor(context: vscode.ExtensionContext, opts: KaminHostOptions = {}) {
    const { onOpenChat, onOpenPermissionConsole, onRegenerateTitle, onTransfer, hostTraits, ...core } = opts
    const defaultProfile = (context as vscode.ExtensionContext & { kaminProfile?: { isDefault: boolean } }).kaminProfile?.isDefault ?? false
    super(context, {
      ...core, hostTraits: hostTraits ?? USER_MACHINE_TRAITS, ownMachine: !hostTraits, defaultProfile,
      // One-shot: bring an upgrading user's Electron Bridge sessions/projects into
      // KaminIDE's sidebar (same store shape + token-key; transcripts resolve
      // server-side by conversationId). No-op after the first run.
      prepareConfig: (store) => { if (defaultProfile) store.migrateFromElectron() },
    })
    this.onRegenerateTitle = onRegenerateTitle
    this.onTransfer = onTransfer
    const tabs = this.getTabManager()
    if (onOpenPermissionConsole) ipcMain.on("bridge:open-console", (_event, id: string) => {
      if (id === tabs.getActiveTabId() && tabs.getConnection(id)?.hasConsole()) onOpenPermissionConsole(id)
    })
    if (onOpenChat) ipcMain.on("bridge:open-chat", () => onOpenChat())
  }

  private selection?: { session: string; choice: number }

  /** One synchronous activation, including the first switch of a newly opened tab. */
  selecting(session: string, choice: number, show: () => void): void {
    const previous = this.selection
    this.selection = { session, choice }
    try { show() } finally { this.selection = previous }
  }

  override broadcast(channel: string, ...args: unknown[]): void {
    if (channel === 'tab:switched' && this.selection) args.push(this.selection)
    super.broadcast(channel, ...args)
    if (channel === 'sources:progress') this.onTransfer?.(args[0] as SourceProgress)
  }

  protected override titleRequested(tabId: string): void {
    if (this.onRegenerateTitle) this.onRegenerateTitle(tabId)
    else super.titleRequested(tabId)
  }

  /** Read-only view of the external-MCP manager — for the status-bar
   *  connected/error count. Narrowed so this accessor can't be used to mutate
   *  server config from an unrelated surface. */
  getMcpManager(): Pick<McpServerManager, "getServers" | "onDidChangeServers"> {
    return this.mcpManager
  }

  // Commands registered in index.ts target only the active tab.
  private activeTarget(expectedTabId?: unknown) {
    const id = this.getTabManager().getActiveTabId()
    return expectedTabId === undefined || expectedTabId === id ? id : null
  }
  private activeConn(expectedTabId?: unknown) {
    const id = this.activeTarget(expectedTabId)
    return id ? { id, conn: this.getTabManager().getConnection(id) } : null
  }
  cmdSendMessage(text: string, expectedTabId?: unknown): boolean {
    const a = this.activeConn(expectedTabId)
    if (!a?.conn || a.conn.isIdentityHeld()) return false
    return this.getTabManager().acts.submitText(a.id, text, randomUUID())
  }
  cmdChangeModel(model: string, engine?: unknown, expectedTabId?: unknown): boolean {
    const a = this.activeConn(expectedTabId)
    if (!a?.conn || !isModelSelection(model, engine)) return false
    this.getTabManager().acts.changeModel(a.id, model, engine)
    return true
  }
  cmdChangeEffort(effort: string, expectedTabId?: unknown): boolean {
    const a = this.activeConn(expectedTabId)
    if (!a?.conn) return false
    return this.getTabManager().acts.changeEffort(a.id, effort)
  }
  cmdInterrupt(expectedTabId?: unknown): boolean {
    const a = this.activeConn(expectedTabId)
    if (!a?.conn) return false
    this.getTabManager().acts.interruptSession(a.id)
    return true
  }
  cmdGetSessionInfo() {
    const a = this.activeConn()
    if (!a?.conn) return null
    const { status, resumeNotFound } = a.conn.getExtendedState()
    return {
      tabId: a.id, status, resumeNotFound: resumeNotFound === true && status === 'error',
      model: a.conn.getLastModel(),
      effort: a.conn.lastEffort,
      engine: a.conn.getEngine(),
    }
  }
  cmdSetPermissionMode(mode: string, expectedTabId?: unknown): boolean {
    const a = this.activeConn(expectedTabId)
    return a?.conn?.selectPermissionMode(mode) ?? false
  }
  cmdCloseSession(expectedTabId?: unknown): boolean {
    const id = this.activeTarget(expectedTabId)
    if (!id) return false
    this.getTabManager().closeTab(id)
    return true
  }

  /** A tab of this run for a tab id of the previous run; null when that tab's
   *  chat is not open now, undefined when the value names no earlier tab. */
  private replayedTab: (tabId: string) => string | null | undefined = () => undefined
  /** How a tab id of the previous run maps to a tab of this one (the embedder
   *  knows which session each tab showed). */
  setReplayedTabResolver(resolve: (tabId: string) => string | null | undefined): void {
    this.replayedTab = resolve
  }

  /** A frame a page sent before KaminIDE closed, given again once by the shell.
   *  The host may already have carried it out (the answer, not the act, can be
   *  what was lost), so only what a repeat cannot change goes on: a message
   *  (the ledger drops one it already has) and a draft (a value, not an act).
   *  An action from before the restart is not acted again: a model change
   *  repeated as a live `/model` saved it as the user's default model, an
   *  interrupt would stop a newer turn. It goes to the tab that shows its
   *  chat now. Page notices have no page any more. */
  protected override inbound(msg: InboundMessage): InboundMessage | undefined {
    // A supervised restart can deliver an old Enter before the view even
    // attaches. Its page checks admission and returns a missing message to
    // the input. Never run a stale copy from the journal.
    const authority = (msg as { nativeAuthority?: unknown } | null)?.nativeAuthority
    if (authority && msg.kind === 'send' && msg.channel === 'pty-submit-text') {
      const id = msg.args?.[0]
      if (typeof id !== 'string' || this.getTabManager().getConnection(id)?.getState().authority !== authority) return undefined
    }
    if ((msg as { __kaminReplayed?: unknown } | null)?.__kaminReplayed !== true) return msg
    if (msg.kind !== 'send' && msg.kind !== 'invoke') return undefined
    if (!REPLAYABLE_CHANNELS.has(msg.channel)) {
      console.warn('[bridge] an action from before the restart is not repeated:', msg.channel)
      return undefined
    }
    const args = Array.isArray(msg.args) ? [...msg.args] : []
    if (typeof args[0] === 'string' && !this.getTabManager().getConnection(args[0])) {
      const tab = this.replayedTab(args[0])
      if (tab === null) {
        console.warn('[bridge] a frame from before the restart names a chat that is not open:', msg.channel)
        return undefined
      }
      if (tab) args[0] = tab
    }
    return { ...msg, args } as InboundMessage
  }
}
