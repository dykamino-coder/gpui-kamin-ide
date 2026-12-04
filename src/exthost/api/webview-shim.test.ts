import { existsSync, readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { expect, it } from "vitest"

// Execute the actual native shim without starting CEF or a browser.
it("rejects oversized UTF-8 state visibly before changing state or sending IPC", () => {
  const shim = "crates/shell/src/host/webview_shim.rs"
  const source = readFileSync(existsSync(shim) ? shim : "crates/shell/src/ui/chat_webview.rs", "utf8")
  const body = source.split("let body = concat!(")[1]?.split("\n    );")[0] ?? ""
  const script = body.split("\n").map((line) => line.trim()).filter((line) => line.startsWith('"'))
    .map((line) => JSON.parse(line.replace(/,$/, "")) as string).join("")
    .replaceAll("__VIEW__", '"test"').replaceAll("__STATE_LIMIT__", "1048576")
    .replace(/^<script>|<\/script>$/g, "")
  const sent: { body: string }[] = []
  let accepted = true
  class XMLHttpRequest {
    status = 200
    responseText = ""
    open(_method: string, _url: string, async: boolean): void { expect(async).toBe(false) }
    setRequestHeader(): void { /* fixture */ }
    send(body: string): void {
      sent.push({ body })
      this.responseText = accepted ? "ok" : "rejected"
    }
  }
  const window = { __kaminInitialState: { saved: true }, __kaminDocument: 1 } as Record<string, unknown>
  runInNewContext(script, { window, document: { readyState: "complete" }, TextEncoder, XMLHttpRequest,
    fetch: (_url: string, request: { body: string }) => { sent.push(request) } })
  const api = (window.acquireVsCodeApi as () => {
    setState: (state: unknown) => unknown; getState: () => unknown
  })()
  const limit = 1024 * 1024
  const fits = "я".repeat((limit - 2) / 2)
  api.setState(fits)
  expect(new TextEncoder().encode(JSON.stringify(fits))).toHaveLength(limit)
  expect(api.getState()).toBe(fits)
  expect(() => api.setState(`${fits}я`)).toThrow(/snapshot exceeds 1048576 UTF-8 bytes/)
  expect(api.getState()).toBe(fits)
  expect(sent).toHaveLength(1)
  expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ sequence: 1, state: fits })
  api.setState(null)
  expect(api.getState()).toBeNull()
  expect(JSON.parse(sent[1]?.body ?? "{}")).toMatchObject({ sequence: 2, state: null })
  accepted = false
  expect(() => api.setState({ rejected: true })).toThrow(/snapshot rejected/)
  expect(api.getState()).toBeNull()
  accepted = true
  api.setState({ retry: true })
  expect(JSON.parse(sent[2]?.body ?? "{}")).toMatchObject({ sequence: 3 })
  expect(JSON.parse(sent[3]?.body ?? "{}")).toMatchObject({ sequence: 3, state: { retry: true } })
})
