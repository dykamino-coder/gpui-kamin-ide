// Claude Bridge — KaminIDE extension (CLIENT). Native-integrated layout.
//
// No duplicate session list: KaminIDE's native sessions are the one list; this
// extension binds each to a Claude conversation (SessionsBridge) and renders the
// conversation in the Claude Bridge TOOL — a webview-view activity (dockable /
// resizable like Search/Tree), NOT an editor-area file tab. Sessions/projects/
// files/editor/terminal/themes are all KaminIDE-native.
// See docs/BRIDGE_VSIX_INTEGRATION.md.
import * as vscode from "vscode"
import { flushStateWrites } from "@kamin/bridge-host/state-writer"
import { disposeShellTools } from "@kamin/bridge-host/main/mcp/tools/shell-prewarm"
import { PermissionConsoleFocus } from "./permission-console-focus"
import * as kaminide from "kaminide"
import { sessionEnds, type Leaving } from "@kamin/bridge-client/host"
import { loadWebviewHtml, PAGES_DIR } from "./webview-html"
import { BridgeHost, type WebviewRole } from "./bridge-host"
import { installEditorContext } from "./editor-context"
import { installMcpStatusBar } from "./mcp-status-bar"
import { transferStatusBar } from './transfer-status-bar'
import { SessionsBridge } from "./sessions-bridge"
import { installNativeSessionTitles } from "./native-session-titles"
import type { INVOKE } from '@kamin/bridge-contracts/page-channels'
import type { SESSION_MENU } from '@kamin/bridge-contracts/session-menu'
import { ipcMain } from "@kaminide/host-compat"
import { configureOwnedNotices, configureTransientNotice } from "@kamin/bridge-host/main/notifications/toast-window"
import { sweepOutputDirectory } from "@kamin/bridge-host/main/mcp/tools/shell-output"
import { ViewLifetimes } from "./view-lifetime"
import { CUSTOMIZE_VIEW_IDS } from "./customize-views"
import { ProgramQuestions } from "./program-questions"
import { ChatViews } from "./chat-views"

const CHAT_VIEW_ID = "claudeBridgeChat"
// Plan / Todos / Agents / Console are SEPARATE tools (own auxiliarybar container
// each, independently pinnable). All load the one `tools.html`; it reads its view
// id from the iframe URL and renders only that section. Console shows the raw
// Claude CLI terminal for the active session. Match contributes.views.
const TOOLS_VIEWS = new Map([
  ["claudeBridgePlanView", "Plan"],
  ["claudeBridgeTodosView", "Todos"],
  ["claudeBridgeAgentsView", "Agents"],
  ["claudeBridgeConsoleView", "Console"],
  ["claudeBridgeToolsUsageView", "Tools"],
])

export function activate(context: vscode.ExtensionContext): void {
  // Saved Bash/PowerShell outputs from earlier runs are bounded by age and
  // total size; clear the leftovers off the startup path.
  setTimeout(() => sweepOutputDirectory(), 0).unref?.()
  // Self-closing completion notices need the host's explicit transient
  // contract; an older host (no `kaminide.window`) keeps the sticky toast.
  const kWindow = (kaminide as { window?: kaminide.WindowApi }).window
  if (typeof kWindow?.showTransientMessage === "function") {
    configureTransientNotice((message, options, ...items) => kWindow.showTransientMessage(message, options, ...items))
  } else {
    configureTransientNotice(null)
  }
  // Chat notices owned by their tab (API 2.2.0): closed with the tab or when
  // their condition ends. An older host keeps the plain shared notices.
  if (typeof kWindow?.showOwnedMessage === "function" && typeof kWindow.closeMessages === "function") {
    const show = kWindow.showOwnedMessage.bind(kWindow)
    const close = kWindow.closeMessages.bind(kWindow)
    configureOwnedNotices({ show: (message, options, ...items) => show(message, options, ...items), close })
  } else {
    configureOwnedNotices(null)
  }
  // Reveal the Claude Bridge tool (its activity), creating/resolving the view.
  const openChat = (): void => {
    void vscode.commands.executeCommand(`${CHAT_VIEW_ID}.focus`)
      .then(undefined, () => vscode.commands.executeCommand("workbench.view.extension.claudeBridge"))
  }
  const openTools = (): void => { void vscode.commands.executeCommand('claudeBridgePlanView.focus') }

  const transfer = transferStatusBar()
  context.subscriptions.push(transfer)
  const host = new BridgeHost(context, {
    onTransfer: transfer.show,
    // A KaminIDE page takes at most 1 MiB in one post.
    partedPosts: true,
    onOpenChat: openChat,
    onOpenPermissionConsole: id => permissionConsole.request(id),
    onRegenerateTitle: tabId => sessionsBridge.regenerateTitleByTab(tabId),
  })
  const questions = new ProgramQuestions(kWindow, host, context)
  const permissionConsole = new PermissionConsoleFocus(
    id => {
      const tabs = host.getTabManager()
      const connection = tabs.getConnection(id)
      return tabs.getActiveTabId() === id && connection?.hasConsole() ? connection.getSessionId() : undefined
    },
    () => { void vscode.commands.executeCommand('workbench.view.extension.claudeBridgeConsole') },
    () => { void vscode.commands.executeCommand('claudeBridgeConsoleView.focus', { keyboardFocus: true }) },
    // A failed transport drops the request; the next reveal offers it again.
    (view, frame) => host.sendTo(view, frame).catch(() => false),
  )
  const sessionsBridge = new SessionsBridge(host, openChat, context.globalStorageUri.fsPath)
  sessionsBridge.install()
  context.subscriptions.push(installNativeSessionTitles(host))
  const menuChannel: typeof SESSION_MENU = 'session:menu'
  ipcMain.handle(menuChannel, (_event, tabId: unknown, action: unknown) => sessionsBridge.runSessionMenu(tabId, action))
  // A page sees only the names of pasted files; the composer links their paths.
  const clipboardChannel: typeof INVOKE.readClipboardFiles = 'read-clipboard-files'
  ipcMain.handle(clipboardChannel, async () => await kWindow?.readClipboardFiles?.() ?? [])
  let disposed = false
  const dispose = (leaving?: Leaving) => {
    if (disposed) return
    disposed = true
    questions.dispose()
    sessionsBridge.dispose()
    host.dispose(leaving)
  }
  stopHost = dispose
  context.subscriptions.push({ dispose: () => dispose() })
  context.subscriptions.push(installEditorContext(host, sessionsBridge))
  // Status-bar item: MCP servers connected/errored → click opens the MCP page.
  context.subscriptions.push(installMcpStatusBar(host.getMcpManager()))

  // Each contributed webview-view (chat + the Plan/Todos/Agents side panel) is
  // its own iframe; both attach to the one BridgeHost (shared session state).
  // Every retained view can refuse posts while hidden. Track visibility
  // per page so only a visible view can exhaust its catch-up attempts.
  const viewLifetimes = new ViewLifetimes()
  context.subscriptions.push(viewLifetimes)
  // A panel that refused its catch-up again and again is not fed snapshots
  // forever: the user is told, and Reload starts its page over.
  const reloads = new WeakMap<vscode.Webview, { name: string; visible: () => boolean; reload: () => void; warned?: boolean }>()
  host.setResyncStalledHandler(async webview => {
    const panel = reloads.get(webview)
    if (!panel?.visible() || panel.warned) return
    panel.warned = true
    try {
      const choice = await vscode.window.showWarningMessage(`The Bridge ${panel.name} panel is not responding.`, 'Reload')
      if (choice === 'Reload' && panel.visible() && reloads.get(webview) === panel && host.isResyncStalled(webview)) panel.reload()
    } catch (error) {
      console.warn('[bridge] panel recovery failed', error)
    } finally {
      panel.warned = false
    }
  })
  const registerView = (viewId: string, htmlFile: string, role: WebviewRole, sessionId?: string): vscode.Disposable => {
    const provider: vscode.WebviewViewProvider = {
      resolveWebviewView(view) {
        console.log(`[bridge] resolveWebviewView ${viewId}`)
        // The page's script is read from disk (pages/), not sent with its HTML.
        const pages = vscode.Uri.joinPath(context.extensionUri, PAGES_DIR)
        view.webview.options = { enableScripts: true, localResourceRoots: [pages] }
        let loads = 0
        // A changed document is what makes the host load the page again.
        const load = (): void => {
          const html = questions.mark(loadWebviewHtml(context.extensionPath, htmlFile, view.webview.asWebviewUri(pages).toString()))
          const lineage = role === "chat" && sessionsBridge.pageLineage
          const first = lineage ? `${html}<!-- kamin-chat:${lineage} -->` : html
          view.webview.html = loads++ ? `${html}<!-- reload ${loads} -->` : first
        }
        load()
        const webview = view.webview
        reloads.set(webview, { name: view.title || TOOLS_VIEWS.get(viewId) || role, visible: () => view.visible, reload: load })
        // The role withholds the per-session firehose (jsonl/streaming/pty) from
        // panels that render none of it — the customize sections get none, the
        // tools panels keep only a projected slice on the webview side. This is
        // what stopped every panel from holding its own ~1GB copy of the store.
        // Only the Console panel draws a chat's terminal; the others get no output of a chat with hooks.
        const attached = host.attach(view.webview, role, {
          untilReady: true, agents: viewId === "claudeBridgeAgentsView", console: viewId === "claudeBridgeConsoleView",
          ...(sessionId ? { one: chatViews.of(sessionId) } : {}),
        })
        if (viewId === 'claudeBridgeConsoleView') permissionConsole.attach(view)
        // Tie the fan-out registration to THIS view's lifetime, not the
        // extension's: a disposed view must leave the broadcast Set (and its
        // visibility/stale bookkeeping) rather than linger as a dead target,
        // and nothing of it stays in the extension's subscriptions
        // (view-lifetime.ts; extension teardown disposes the live views).
        const owned: { dispose(): unknown }[] = [attached, questions.listen(webview), { dispose: () => reloads.delete(webview) }]
        // Customize also receives replayable tab events. Showing a page
        // flushes deferred replies and recovers any missed state once.
        const visibility = () => host.setWebviewVisible(view.webview, view.visible)
        if (sessionId) owned.push(chatViews.show(sessionId, view))
        visibility()
        owned.push(view.onDidChangeVisibility(visibility))
        viewLifetimes.bind(view, ...owned)
      },
    }
    return vscode.window.registerWebviewViewProvider(viewId, provider, { webviewOptions: { retainContextWhenHidden: true } })
  }
  const chatViews = new ChatViews(host, sessionsBridge, (viewId, sessionId) => registerView(viewId, "chat.html", "chat", sessionId))
  host.setResyncHandler(views => sessionsBridge.resyncActive(views))
  context.subscriptions.push(chatViews, registerView(CHAT_VIEW_ID, "chat.html", "chat"))
  // Tools panels consume the session stream too and also drop posts while hidden,
  // so each gets the same resync-on-reveal as chat.
  for (const id of TOOLS_VIEWS.keys()) context.subscriptions.push(registerView(id, "tools.html", "tools"))
  // Bridge's Settings/Skills/MCP/… pages, hosted inside KaminIDE's Customize as a
  // tree of separate pages. Each selects its section from the iframe URL.
  for (const id of CUSTOMIZE_VIEW_IDS) context.subscriptions.push(registerView(id, "customize.html", "customize"))

  context.subscriptions.push(
    vscode.commands.registerCommand("claude-bridge.openChat", openChat),
    vscode.commands.registerCommand("claude-bridge.openTools", openTools),
    vscode.commands.registerCommand("claude-bridge.reconnect", openChat),
    // Native session context menu → regenerate the AI title from chat (/rename).
    vscode.commands.registerCommand("claude-bridge.regenerateTitle", (kaminId: unknown) => {
      if (typeof kaminId === "string") sessionsBridge.regenerateTitleByKamin(kaminId)
    }),
    // Everything the extension does itself is also a command: end-to-end
    // tests call these and do not imitate clicks.
    // Automation can pass getSessionInfo().tabId last to reject a changed active chat.
    vscode.commands.registerCommand("claude-bridge.sendMessage", (text: unknown, expectedTabId?: unknown) =>
      typeof text === "string" && host.cmdSendMessage(text, expectedTabId)),
    vscode.commands.registerCommand("claude-bridge.changeModel", (model: unknown, engine?: unknown, expectedTabId?: unknown) =>
      typeof model === "string" && host.cmdChangeModel(model, engine, expectedTabId)),
    vscode.commands.registerCommand("claude-bridge.changeEffort", (effort: unknown, expectedTabId?: unknown) =>
      typeof effort === "string" && host.cmdChangeEffort(effort, expectedTabId)),
    vscode.commands.registerCommand("claude-bridge.interrupt", (expectedTabId?: unknown) => host.cmdInterrupt(expectedTabId)),
    vscode.commands.registerCommand("claude-bridge.getSessionInfo", () => host.cmdGetSessionInfo()),
    // Tools panel and end-to-end tests: show the uses of a tool in the chat.
    vscode.commands.registerCommand("claude-bridge.openToolUsage", host.openToolUsage),
    // The life of a session. The host's own sessions API creates and activates
    // it, and sessionsBridge then opens the tab.
    vscode.commands.registerCommand("claude-bridge.newSession", async (projectId: unknown, name: unknown) =>
      await kaminide.sessions.createSession({
        ...(typeof projectId === "string" ? { projectId } : {}),
        ...(typeof name === "string" ? { name } : {}),
      })),
    vscode.commands.registerCommand("claude-bridge.activateSession", async (kaminId: unknown) =>
      typeof kaminId === "string" ? await kaminide.sessions.setActiveSession(kaminId) : false),
    // The program keeps what is typed for a chosen chat until the page shows it.
    vscode.commands.registerCommand("claude-bridge.showsSession", (kaminId: unknown) =>
      typeof kaminId === "string" && sessionsBridge.shown.shows(kaminId)),
    vscode.commands.registerCommand("claude-bridge.closeSession", (expectedTabId?: unknown) => host.cmdCloseSession(expectedTabId)),
    vscode.commands.registerCommand("claude-bridge.deleteSession", (kaminId: unknown) =>
      typeof kaminId === "string" && kaminId
        ? sessionsBridge.deleteSession(kaminId)
        : Promise.resolve({ ok: false, error: "Invalid session id." }),
    ),
    vscode.commands.registerCommand("claude-bridge.setPermissionMode", (mode: unknown, expectedTabId?: unknown) =>
      typeof mode === "string" && host.cmdSetPermissionMode(mode, expectedTabId)),
  )
}

let stopHost: ((leaving?: Leaving) => void) | undefined
/** The window is gone by then; only its process waits for the server. */
const END_MS = 2000

export async function deactivate(): Promise<void> {
  // Undefined for a reload, and in a program that does not say: the server gives the chats a minute to come back.
  stopHost?.((kaminide as Partial<typeof kaminide>).exitReason?.())
  stopHost = undefined
  disposeShellTools()
  const deadline = Date.now() + 5000
  await sessionEnds(END_MS)
  await flushStateWrites(deadline - Date.now())
}
