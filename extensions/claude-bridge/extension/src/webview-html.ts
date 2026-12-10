import fs from "node:fs"
import path from "node:path"

/** Where the shipped pages' scripts are (webview/build.mjs writes them). */
export const PAGES_DIR = "pages"
/** The placeholder a shipped page has for the URL its script is loaded from. */
const ASSET_BASE = "%BRIDGE_ASSET_BASE%"

/** A shipped page, its script URL pointing at `assetBase` (the view's resource
 *  URL of PAGES_DIR). The page's 1.7-2 MB script stays on disk: inlined, it went
 *  through the host socket to every view at each start. */
export function loadWebviewHtml(extensionPath: string, file: string, assetBase: string): string {
  try {
    return fs.readFileSync(path.join(extensionPath, file), "utf8").split(ASSET_BASE).join(assetBase)
  } catch {
    return "<html><body style='font-family:system-ui;padding:16px;color:#e1e4e8'>"
      + `<h2>Claude Bridge</h2><p>${file} missing — run <code>npm run build</code> in extensions/claude-bridge/webview.</p></body></html>`
  }
}
