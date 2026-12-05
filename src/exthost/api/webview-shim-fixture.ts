import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

// Execute the production native shim, without CEF or a browser.
export function fixture(loading = false, address = { id: "test", owner: "owner", document: "document" }) {
  const source = readFileSync("crates/shell/src/host/webview_shim.rs", "utf8")
  const body = source.split("let body = concat!(")[1]?.split("\n    );")[0] ?? ""
  const script = (source.includes('include_str!("webview_transport.js")')
    ? readFileSync("crates/shell/src/host/webview_transport.js", "utf8")
    : body.split("\n").map(line => line.trim()).filter(line => line.startsWith('"'))
      .map(line => JSON.parse(line.replace(/,$/, "")) as string).join(""))
    .replaceAll("__VIEW__", JSON.stringify(address.id)).replaceAll("__STATE_LIMIT__", "1048576")
    .trim().replace(/^<script>|<\/script>$/g, "")
  const requests: { body: string; finish: (ok: boolean) => void }[] = []
  const synchronousRequests: string[] = []
  const delivered: unknown[] = []
  let domReady = () => { /* replaced by the DOM listener when loading */ }
  const window = { __kaminInitialState: { saved: true }, __kaminDocument: 1,
    __kaminTarget: { owner: address.owner, document: address.document },
    dispatchEvent: (event: { data: unknown }) => { delivered.push(event.data) } } as Record<string, unknown>
  runInNewContext(script, { window, document: { readyState: loading ? "loading" : "complete",
    addEventListener: (_name: string, callback: () => void) => { domReady = callback } },
    MessageEvent: class { data: unknown; constructor(_name: string, init: { data: unknown }) { this.data = init.data } },
    TextEncoder, console, setTimeout, clearTimeout,
    XMLHttpRequest: class {
      status = 200
      responseText = "ok"
      private async = true
      open(_method: string, _url: string, async: boolean) { this.async = async }
      send(body: string) { if (!this.async) synchronousRequests.push(body) }
    },
    fetch: (_url: string, request: { body: string }) => new Promise(resolve => {
      if ((JSON.parse(request.body) as { __kaminReady?: boolean }).__kaminReady) { resolve({ ok: true }); return }
      requests.push({ body: request.body, finish: ok => { resolve({ ok, text: () => Promise.resolve(ok ? "ok" : "rejected") }) } })
    }) })
  const api = (window.acquireVsCodeApi as () => {
    setState: (state: unknown) => unknown; getState: () => unknown; postMessage: (msg: unknown) => void
  })()
  return { api, requests, synchronousRequests, delivered, domReady: () => { domReady() },
    deliver: (batch: unknown[]) => { (window.__kaminDeliver as (batch: unknown[]) => void)(batch) } }
}

