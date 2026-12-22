import { expect, it, vi } from 'vitest'
import type { WebviewViewProvider } from 'vscode'
import { activate } from './index'
import manifest from '../../../../builtin-extensions/claude-bridge/package.json'

const { providers, visible, reply } = vi.hoisted(() => ({
  providers: new Map<string, WebviewViewProvider>(),
  visible: vi.fn(),
  reply: vi.fn(),
}))
vi.mock('vscode', () => ({
  window: { registerWebviewViewProvider: (id: string, p: WebviewViewProvider) => providers.set(id, p) },
  commands: { registerCommand: vi.fn() },
  Uri: { joinPath: vi.fn() },
}))
vi.mock('kaminide', () => ({ window: undefined }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-prewarm', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-output', () => ({ sweepOutputDirectory: vi.fn() }))
vi.mock('@kamin/bridge-host/main/notifications/toast-window', () => ({
  configureOwnedNotices: vi.fn(), configureTransientNotice: vi.fn(),
}))
vi.mock('./bridge-host', () => ({
  BridgeHost: class {
    attach() { return { dispose: vi.fn() } }
    getMcpManager() {}
    setResyncStalledHandler() {}
    setResyncHandler() {}
    setWebviewVisible = visible
    flushDeferredReplies = reply
  },
}))
vi.mock('./sessions-bridge', () => ({ SessionsBridge: class { install() {} } }))
vi.mock('./webview-html', () => ({ loadWebviewHtml: () => '', PAGES_DIR: 'pages' }))
vi.mock('./editor-context', () => ({ installEditorContext: vi.fn() }))
vi.mock('./mcp-status-bar', () => ({ installMcpStatusBar: vi.fn() }))
vi.mock('./native-session-titles', () => ({ installNativeSessionTitles: vi.fn() }))

it('seeds visibility and tracks each retained Customize view until disposal', () => {
  activate({ subscriptions: [], globalStorageUri: { fsPath: '' } } as never)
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

it('registers a provider for every view the manifest declares', () => {
  activate({ subscriptions: [], globalStorageUri: { fsPath: '' } } as never)
  const declared = Object.values(manifest.contributes.views).flat().map(view => view.id)
  expect([...providers.keys()].sort()).toEqual(declared.sort())
})
