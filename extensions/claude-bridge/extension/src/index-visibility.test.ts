import { expect, it, vi } from 'vitest'
import type { WebviewViewProvider } from 'vscode'
import { activate } from './index'
import manifest from '../../../../builtin-extensions/claude-bridge/package.json'

const { providers, visible, reply, warn, close, stalled, recovered, recovering } = vi.hoisted(() => ({
  warn: vi.fn(),
  close: vi.fn(),
  stalled: vi.fn(),
  recovered: vi.fn(),
  recovering: vi.fn(),
  providers: new Map<string, WebviewViewProvider>(),
  visible: vi.fn(),
  reply: vi.fn(),
}))
vi.mock('vscode', () => ({
  window: { registerWebviewViewProvider: (id: string, p: WebviewViewProvider) => providers.set(id, p) },
  commands: { registerCommand: vi.fn() },
  Uri: { joinPath: vi.fn() },
}))
vi.mock('kaminide', () => ({ window: undefined, sessions: { all: [], onDidChangeSessions: () => ({ dispose() {} }), onDidChangeActiveSession: () => ({ dispose() {} }) } }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-prewarm', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-output', () => ({ sweepOutputDirectory: vi.fn() }))
vi.mock('@kamin/bridge-host/main/notifications/toast-window', () => ({
  configureOwnedNotices: vi.fn(), configureTransientNotice: vi.fn(), showOwnedNotice: warn, closeOwnedNotices: close,
}))
vi.mock('@kamin/bridge-host/main/config/store', () => ({ ConfigStore: { open: async () => ({}) } }))
vi.mock('./bridge-host', () => ({
  BridgeHost: class {
    attach() { return { dispose: vi.fn() } }
    getMcpManager() {}
    getConfigStore() { return { get: () => ({}), onDidChange: () => () => {} } }
    setResyncStalledHandler = stalled
    setResyncRecoveredHandler = recovered
    isResyncStalled = recovering
    setResyncHandler() {}
    setWebviewVisible = visible
    flushDeferredReplies = reply
  },
}))
vi.mock('./sessions-bridge', () => ({ SessionsBridge: class { install() {} } }))
vi.mock('./webview-html', () => ({ loadWebviewHtml: () => '', PAGES_DIR: 'pages' }))
vi.mock('./editor-context', () => ({ installEditorContext: vi.fn() }))
vi.mock('./mcp-status-bar', () => ({ installMcpStatusBar: vi.fn() }))
vi.mock('./transfer-status-bar', () => ({ transferStatusBar: vi.fn(() => ({ dispose() {}, show() {} })) }))
vi.mock('./native-session-titles', () => ({ installNativeSessionTitles: vi.fn() }))

it('seeds visibility and tracks each retained Customize view until disposal', async () => {
  await activate({ subscriptions: [], globalStorageUri: { fsPath: '' } } as never)
  for (const id of ['claudeBridgeCzSettings', 'claudeBridgeCzCompatibility', 'claudeBridgeChat', 'claudeBridgePlanView']) {
    const webview = { asWebviewUri: () => 'fixture' }
    let change = () => {}
    let dispose = () => {}
    const stop = vi.fn()
    const view = {
      webview, visible: false,
      onDidChangeVisibility(fn: () => void) { change = fn; return { dispose: stop } },
      onDidDispose(fn: () => void) { dispose = fn },
    }
    visible.mockClear()
    providers.get(id)!.resolveWebviewView(view as never, {} as never, {} as never)
    view.visible = true
    change()
    view.visible = false
    change()
    expect(visible.mock.calls, id).toEqual([[webview, false], [webview, true], [webview, false]])
    expect(reply).not.toHaveBeenCalled() // setWebviewVisible already flushes on reveal
    dispose()
    expect(stop).toHaveBeenCalledOnce()
  }
})

it('names the stalled tools panel, keeps one warning open and reloads only a still-stalled live view', async () => {
  await activate({ subscriptions: [], globalStorageUri: { fsPath: '' } } as never)
  const notify = stalled.mock.calls.at(-1)![0]
  const webview = { asWebviewUri: () => 'fixture', html: '' }
  let dispose = () => {}
  const view = { webview, visible: true, onDidChangeVisibility: () => ({ dispose() {} }),
    onDidDispose(fn: () => void) { dispose = fn } }
  const id = 'claudeBridgeTodosView'
  providers.get(id)!.resolveWebviewView(view as never, {} as never, {} as never)
  const title = Object.values(manifest.contributes.views).flat().find(v => v.id === id)!.name
  let respond!: (choice: string) => void
  warn.mockReturnValueOnce(new Promise(resolve => { respond = resolve }))
  view.visible = false
  await notify(webview)
  expect(warn).not.toHaveBeenCalled()
  view.visible = true
  const first = notify(webview)
  await notify(webview)
  expect(warn).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith(`panel/${id}`, 'warning', `The Bridge ${title} panel is not responding.`, ['Reload'])
  const caughtUp = recovered.mock.calls.at(-1)![0]
  caughtUp({})
  expect(close, 'another panel').not.toHaveBeenCalled()
  caughtUp(webview)
  expect(close, 'the warning leaves the screen by itself').toHaveBeenCalledWith(`panel/${id}`)
  recovering.mockReturnValue(false)
  respond('Reload')
  await first
  expect(webview.html).toBe('')
  close.mockClear()
  caughtUp(webview)
  expect(close, 'nothing to close').not.toHaveBeenCalled()
  recovering.mockReturnValue(true)
  warn.mockResolvedValue('Reload')
  await notify(webview)
  expect(webview.html).toContain('reload 2')
  const late = notify(webview)
  dispose()
  await late
  expect(webview.html).toContain('reload 2')
})

it('registers a provider for every view the manifest declares', async () => {
  await activate({ subscriptions: [], globalStorageUri: { fsPath: '' } } as never)
  const declared = Object.values(manifest.contributes.views).flat().map(view => view.id)
  expect([...providers.keys()].sort()).toEqual(declared.sort())
})
