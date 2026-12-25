// The webview transport's own log: refused and failed posts, said with which
// page, which document and why, so a page that is refused everything can be
// explained from host.log alone.
import { Console } from "node:console"

// Extensions may forward the global console to a webview. Transport failures
// must use an independent sink or a refused log recursively creates more posts.
export const transportLog = new Console({ stdout: process.stderr, stderr: process.stderr })

/** One refused post: which page, which document, and why. */
export function refusedLog(id: string, owner: string, document: string, reason: string, extra: Record<string, number> = {}): void {
  transportLog.warn("[webview] post refused", JSON.stringify({ view: id, owner, document, reason, ...extra }))
}
