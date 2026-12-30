// Shared contracts for the webview registry and its lifecycle owners.
import type { URI } from "vscode-uri"
import type { Receipt } from "./webview-early.js"

export type Broadcast = (channel: string, payload: unknown) => unknown

/** `webview.options` slice (d.ts WebviewOptions). */
export interface WebviewOptions {
  enableScripts?: boolean
  enableForms?: boolean
  enableCommandUris?: boolean | readonly string[]
  localResourceRoots?: readonly URI[] // B7c-2: honored for asWebviewUri/CSP
  portMapping?: readonly unknown[]
}

/** `panel.options` slice (d.ts WebviewPanelOptions) — distinct from the webview
 *  slice. `createWebviewPanel` receives the intersection of both. */
export interface WebviewPanelOptions {
  enableFindWidget?: boolean
  retainContextWhenHidden?: boolean
}

export type CreateWebviewOptions = WebviewPanelOptions & WebviewOptions

/** Registry-facing controls for one live panel — how inbound renderer events
 *  reach the extension-facing emitters. */
export interface PanelControls {
  owner?: string
  /** Logical document currently published by this mounted provider/panel. */
  document?: () => string
  receiveMessage: (msg: unknown, receipt?: Receipt) => boolean
  setViewState: (active: boolean, visible: boolean, column?: number) => void
  /** The state the shell last gave the page, kept across its closing notice. */
  viewState?: () => { active: boolean; visible: boolean }
  fireDispose: () => void
  /** Host-initiated close (e.g. owning extension disabled): disposes the panel
   *  AND broadcasts the dispose so the renderer drops the tab. Views omit it. */
  hostDispose?: () => void
}

/** A `WebviewViewProvider` (B7b) — resolveWebviewView is called lazily when the
 *  view first becomes visible in the renderer. */
export interface WebviewViewProvider {
  resolveWebviewView: (view: unknown, context: { state: unknown }, token: unknown) => void | Promise<void>
}

/** Per-id provider + the extension root used for default localResourceRoots. */
export interface ViewRegistration {
  extensionId: string
  provider: WebviewViewProvider
  extensionRoot: string | undefined
  /** `retainContextWhenHidden`: its page lives on while hidden. */
  retained: boolean
  generation: string
}

/** Read live workspace folder paths for default localResourceRoots. */
export interface WorkspaceRootsHost {
  getFolderPath: () => string | null
  onDidSelectFolder?: (fn: (path: string | null) => void) => () => void
  onDidChangeFolder?: (fn: (path: string | null) => void) => () => void
}

/** `WebviewPanelSerializer` — restores a panel's content across restarts. */
export interface WebviewPanelSerializerLike {
  deserializeWebviewPanel: (panel: unknown, state: unknown) => void | Promise<void>
}

/** One persisted open panel (for cross-restart restore). */
export interface PersistedPanel {
  /** Absent in legacy records: never infer an owner from whoever registers first. */
  extensionId?: string
  viewType: string
  title: string
  state: unknown
}

/** Disk persistence of open panels (injected; backed by a JsonStore in the host). */
export interface WebviewStore {
  available?: () => boolean
  onRecovery?: (fn: () => void) => () => void
  load: (root?: string | null) => PersistedPanel[]
  save: (panels: PersistedPanel[], root?: string | null) => void
  loadViewState?: (key: string) => unknown
  queueViewState?: (key: string, state: unknown, bytes: number) => void
  saveViewState?: (key: string, state: unknown) => void
  confirmState?: (editor: boolean) => Promise<boolean>
  confirmChanges?: () => Promise<void>
  forgetViewStates?: (extensionId: string, provider: string, viewId: string) => void
}
