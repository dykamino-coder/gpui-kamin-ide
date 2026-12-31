import fs from "node:fs"
import path from "node:path"

/** Where the shipped pages' scripts are (webview/build.mjs writes them). */
export const PAGES_DIR = "pages"
/** The desktop build emits one local script and stylesheet per page. */
const ASSET = /%BRIDGE_ASSET_BASE%\/([\w-]+\.(?:js|css))(?=["'])/g

/** A shipped page, its script URL pointing at `assetBase` (the view's resource
 *  URL of PAGES_DIR). The page's 1.7-2 MB script stays on disk: inlined, it went
 *  through the host socket to every view at each start. */
export function loadWebviewHtml(extensionPath: string, file: string, assetBase: string): string {
  try {
    // A previous installation may have cached a script with the old switch
    // protocol. The shell run survives host restarts: identical HTML is what
    // lets the shell keep a live chat, including an unfinished draft.
    const run = process.env.KAMIN_SHELL_RUN
    const stamp = run ? `?run=${encodeURIComponent(run)}` : ""
    return fs.readFileSync(path.join(extensionPath, file), "utf8")
      .replace(ASSET, (_, name: string) => `${assetBase}/${name}${stamp}`)
  } catch {
    return "<html><body style='font-family:system-ui;padding:16px;color:#e1e4e8'>"
      + `<h2>KBridge</h2><p>${file} missing — run <code>npm run build</code> in extensions/claude-bridge/webview.</p></body></html>`
  }
}
