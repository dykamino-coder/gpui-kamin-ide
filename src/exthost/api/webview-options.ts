import type { CreateWebviewOptions, WebviewOptions, WebviewPanelOptions } from "./webview-types.js"

/** Split the `createWebviewPanel` options intersection into the two d.ts slices,
 *  copying only PRESENT keys (exactOptionalPropertyTypes rejects explicit
 *  undefined). The page exposes the roots it resolved, so the extension reads
 *  back what `asWebviewUri` is actually confined to. */
export function splitCreateOptions(options: CreateWebviewOptions): { webviewOptions: WebviewOptions; panelOptions: WebviewPanelOptions } {
  const webviewOptions: WebviewOptions = {}
  if (options.localResourceRoots !== undefined) webviewOptions.localResourceRoots = options.localResourceRoots
  if (options.enableScripts !== undefined) webviewOptions.enableScripts = options.enableScripts
  if (options.enableForms !== undefined) webviewOptions.enableForms = options.enableForms
  if (options.enableCommandUris !== undefined) webviewOptions.enableCommandUris = options.enableCommandUris
  if (options.portMapping !== undefined) webviewOptions.portMapping = options.portMapping
  const panelOptions: WebviewPanelOptions = {}
  if (options.enableFindWidget !== undefined) panelOptions.enableFindWidget = options.enableFindWidget
  if (options.retainContextWhenHidden !== undefined) panelOptions.retainContextWhenHidden = options.retainContextWhenHidden
  return { webviewOptions, panelOptions }
}

const VIEW_COLUMN_ONE = 1

/** vscode ShowOptions: a ViewColumn number or `{ viewColumn, preserveFocus }`. */
export function viewColumnOf(showOptions: unknown): number {
  if (typeof showOptions === "number") return showOptions
  if (showOptions && typeof showOptions === "object" && "viewColumn" in showOptions) {
    const v = (showOptions).viewColumn
    if (typeof v === "number") return v
  }
  return VIEW_COLUMN_ONE
}
