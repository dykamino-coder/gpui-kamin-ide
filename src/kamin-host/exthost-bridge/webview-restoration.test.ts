// GPUI's WS methods -> parent/child RPC -> a loaded extension's callbacks.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { startExtHost } from "../../exthost/index.js"
import type { MessagePortLike } from "../port.js"
import type { RpcFrame } from "../protocol.js"
import { RpcEndpoint } from "../rpc.js"
import { initConfig } from "../services/config.js"
import { confirmWebviewChanges, confirmWebviewState, forgetWebviewStates, initStorage, loadWebviewState, saveWebviewState } from "../services/storage.js"
import { loadViewState, saveViewState } from "../services/webview-state-store.js"
import { testDirectories } from "../test-directories.js"
import { buildInvokeTable } from "./child-invoke.js"
import { buildSessionsHost, buildStorageHost, buildWorkspaceHost, type ChildDeps } from "./child-proxies.js"
import { exthostMethods } from "./parent-methods.js"
import type { ExtHostHandle } from "./parent.js"
import { CHILD_INVOKE } from "./protocol.js"

const tmp = testDirectories()

function endpoints(): [RpcEndpoint, RpcEndpoint] {
  const listeners: ((frame: RpcFrame) => void)[][] = [[], []]
  const port = (side: number): MessagePortLike => ({
    post: frame => { queueMicrotask(() => { for (const fn of listeners[1 - side] ?? []) fn(structuredClone(frame)) }) },
    onFrame: fn => { listeners[side]?.push(fn) },
  })
  return [new RpcEndpoint(port(0)), new RpcEndpoint(port(1))]
}

it.each(["startup", "webview", "legacy"])("delivers snapshot and restores through real RPC with %s activation", async (activation) => {
  const root = tmp()
  const extensionRoot = join(root, "extensions", "fixture")
  mkdirSync(extensionRoot, { recursive: true })
  mkdirSync(join(root, "empty"), { recursive: true })
  writeFileSync(join(extensionRoot, "package.json"), JSON.stringify({
    publisher: "audit", name: "restoration", version: "1.0.0", main: "extension.cjs", activationEvents: activation === "startup" ? ["*"] : ["onWebviewPanel:audit.panel"],
    contributes: { views: { sidebar: [{ id: "audit.cold", type: "webview", name: "Never registered" }] } },
  }))
  // Registration is deliberately late: restore reaches the real host first.
  writeFileSync(join(extensionRoot, "extension.cjs"), `
    const vscode = require('vscode');
    exports.activate = async context => {
      const received = { views: [], panels: [] };
      const register = () => {
        context.subscriptions.push(vscode.window.registerWebviewViewProvider('audit.form', {
          resolveWebviewView(view, context) { received.views.push(context.state); }
        }));
        context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('audit.panel', {
          deserializeWebviewPanel(panel, state) { received.panels.push(state); panel.webview.html = 'restored-without-command'; }
        }));
      };
      ${activation !== "startup" ? "register();" : ""}
      context.subscriptions.push(vscode.commands.registerCommand('audit.register', register));
      context.subscriptions.push(vscode.commands.registerCommand('audit.received', () => received));
    };
  `)
  initConfig(root)
  initStorage(root)
  const unused = <T>(): Promise<T> => Promise.reject(new Error("unused fixture host service"))
  const deps: ChildDeps = {
    call: unused,
    requestRenderer: unused, watchFiles: () => () => undefined,
    sessions: {
      snapshot: () => ({ projects: [], sessions: [], activeSessionId: null }), active: () => null,
      onChange: () => ({ dispose() { /* fixture */ } }), onActiveChange: () => ({ dispose() { /* fixture */ } }),
    },
  }
  const publications: unknown[] = []
  const choices: unknown[] = []
  const host = await startExtHost({
    builtinDir: join(root, "empty"), userExtDir: join(root, "extensions"), broadcast: (_method, payload) => { publications.push(payload) },
    showMessage: () => Promise.resolve(undefined), closeMessages: () => undefined, showInputBox: () => Promise.resolve(undefined), showQuickPick: (items) => { choices.push(items); return Promise.resolve([0]) },
    showOpenDialog: () => Promise.resolve(null), showSaveDialog: () => Promise.resolve(null), openExternal: () => Promise.resolve(false), revealPath: path => Promise.reject(new Error(`There is no such file or folder: ${path}`)),
    readClipboard: () => Promise.resolve(""), readClipboardFiles: () => Promise.resolve([]), emitOutputEvent: () => undefined,
    workspaceHost: buildWorkspaceHost(deps), storage: buildStorageHost(unused),
    sessionsHost: buildSessionsHost(deps),
    webviewStore: { load: () => [{ ...(activation === "legacy" ? {} : { extensionId: "audit.restoration" }), viewType: "audit.panel", title: "Saved", state: { panelDraft: "saved" } }], save: () => undefined,
      loadViewState: loadWebviewState, queueViewState: saveWebviewState, forgetViewStates: forgetWebviewStates, confirmState: confirmWebviewState, confirmChanges: confirmWebviewChanges },
  })
  try {
    const [parent, child] = endpoints()
    const table = buildInvokeTable(host, value => value)
    child.handle(CHILD_INVOKE, (method, ...params) => {
      const handler = table[method as string]
      if (!handler) throw new Error(`Unknown fixture child method ${String(method)}`)
      return handler(...params)
    })
    const invoke: ExtHostHandle["invoke"] = (method, ...params) => parent.call(CHILD_INVOKE, method, ...params)
    const methods = new Map(exthostMethods({ invoke } as ExtHostHandle, join(root, "empty")))
    const call = (method: string, ...params: unknown[]) => {
      const handler = methods.get(method)
      if (!handler) throw new Error(`Unknown fixture parent method ${method}`)
      return handler(...params)
    }
    // The one that clicked learns why nothing opened.
    await expect(host.executeCommand("revealFileInOS", { fsPath: "C:\\gone" })).rejects.toThrow("no such file or folder: C:\\gone")
    await call("kamin:webview:restore")
    if (activation === "startup") {
      // Startup activation runs independently of the RPC table. The command is
      // registered dynamically, with no onCommand activation in this fixture.
      await expect.poll(() => host.listExtensions().find(ext => ext.id === "audit.restoration")?.active).toBe(true)
      await host.executeCommand("audit.register")
    }
    await expect.poll(() => publications).toContainEqual(expect.objectContaining({ html: "restored-without-command" }))
    expect(choices).toHaveLength(0)
    await call("kamin:webviewView:resolve", "audit.form", { provider: extensionRoot, state: { draft: "from Rust" } })
    await expect.poll(() => host.executeCommand("audit.received")).toEqual({
      views: [{ draft: "from Rust" }], panels: [{ panelDraft: "saved" }],
    })
    for (const hasState of [true, false]) {
      expect(await call("kamin:webview:persistState", "audit.form", null, "other-provider", hasState)).toBe(false)
      expect(await call("kamin:webview:persistState", "missing", null, extensionRoot, hasState)).toBe(false)
      expect(await call("kamin:webview:persistState", "audit.form", null, extensionRoot, hasState)).toBe(true)
      await call("kamin:webview:closed", "audit.form")
      await call("kamin:webviewView:resolve", "audit.form")
    }
    await expect.poll(() => host.executeCommand("audit.received")).toEqual({
      views: [{ draft: "from Rust" }, null, undefined], panels: [{ panelDraft: "saved" }],
    })
    // GPUI shutdown drains through RPC while the child is still alive, before dispose.
    const key = new ViewOwnerKey("audit.restoration", extensionRoot, "audit.form", null).storage()
    expect(await call("kamin:webview:flushState")).toBe(true)
    await saveViewState(root, key, { draft: "old archived form" })
    expect(await loadViewState(root, key)).toEqual({ draft: "old archived form" })
    expect(await call("kamin:webview:persistState", "audit.form", undefined, extensionRoot, false)).toBe(true)
    expect(await call("kamin:webview:flushState")).toBe(true)
    expect(await loadViewState(root, key)).toBeUndefined()
    // Check disk before any explicit flush: a crash here must leave exactly
    // what was acknowledged to the shell, both on save and disable.
    expect(await call("kamin:webview:persistState", "audit.form", "newest", extensionRoot, true, null, key)).toBe(true)
    expect(await loadViewState(root, key)).toBe("newest")
    await call("kamin:extensions:setEnabled", "audit.restoration", false)
    expect(await loadViewState(root, key)).toBeUndefined()
    expect(publications.filter(p => (p as { id?: string }).id === "audit.cold")).toEqual([{ id: "audit.cold", provider: extensionRoot, extensionId: "audit.restoration" }])
    await host.uninstallExtension("audit.restoration")
    expect(publications.filter(p => (p as { id?: string }).id === "audit.cold")).toHaveLength(2)
  } finally {
    host.dispose()
  }
})
