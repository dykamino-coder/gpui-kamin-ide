import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { expect, it, vi } from "vitest"

// Execute the production native shim, without CEF or a browser.
function fixture() {
  const source = readFileSync("crates/shell/src/host/webview_shim.rs", "utf8")
  const body = source.split("let body = concat!(")[1]?.split("\n    );")[0] ?? ""
  const script = body.split("\n").map(line => line.trim()).filter(line => line.startsWith('"'))
    .map(line => JSON.parse(line.replace(/,$/, "")) as string).join("")
    .replaceAll("__VIEW__", '"test"').replaceAll("__STATE_LIMIT__", "1048576")
    .replace(/^<script>|<\/script>$/g, "")
  const requests: { body: string; finish: (ok: boolean) => void }[] = []
  const synchronousRequests: string[] = []
  const window = { __kaminInitialState: { saved: true }, __kaminDocument: 1 } as Record<string, unknown>
  runInNewContext(script, { window, document: { readyState: "complete" }, TextEncoder, console, setTimeout, clearTimeout,
    XMLHttpRequest: class {
      status = 200
      responseText = "ok"
      private async = true
      open(_method: string, _url: string, async: boolean) { this.async = async }
      send(body: string) { if (!this.async) synchronousRequests.push(body) }
    },
    fetch: (_url: string, request: { body: string }) => new Promise(resolve => {
      requests.push({ body: request.body, finish: ok => { resolve({ ok, text: () => Promise.resolve(ok ? "ok" : "rejected") }) } })
    }) })
  const api = (window.acquireVsCodeApi as () => {
    setState: (state: unknown) => unknown; getState: () => unknown
  })()
  return { api, requests, synchronousRequests }
}

it("updates state immediately, coalesces a burst and delivers its final value after delayed ACK", async () => {
  const { api, requests, synchronousRequests } = fixture()
  const started = performance.now()
  expect(() => api.setState("first")).not.toThrow()
  const elapsed = performance.now() - started
  expect(synchronousRequests).toHaveLength(0)
  expect(api.getState()).toBe("first")
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  for (let i = 0; i < 100; i++) api.setState({ draft: i })
  expect(api.getState()).toEqual({ draft: 99 })
  expect(requests).toHaveLength(1)
  requests[0]?.finish(true)
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({ sequence: 101, state: { draft: 99 } })
  requests[1]?.finish(true)
  console.info(`setState with withheld host ACK: ${elapsed.toFixed(3)} ms; host waits in call: 0`)
})

it("rejects oversized UTF-8 locally without losing the accepted local state", async () => {
  const { api, requests } = fixture()
  const fits = "я".repeat((1048576 - 2) / 2)
  expect(new TextEncoder().encode(JSON.stringify(fits))).toHaveLength(1048576)
  api.setState(fits)
  expect(() => api.setState(`${fits}я`)).toThrow(/snapshot exceeds 1048576 UTF-8 bytes/)
  expect(api.getState()).toBe(fits)
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  expect(JSON.parse(requests[0]?.body ?? "{}")).toMatchObject({ sequence: 1, state: fits })
  requests[0]?.finish(true)
})

it("retries a refused snapshot asynchronously and lets a newer draft supersede it", async () => {
  const { api, requests } = fixture()
  api.setState({ draft: "old" })
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  requests[0]?.finish(false)
  api.setState(null)
  expect(api.getState()).toBeNull()
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({ sequence: 2, state: null })
  requests[1]?.finish(true)
})

it("retries the final draft with a fresh sequence after a failed acknowledgement", async () => {
  const { api, requests } = fixture()
  api.setState({ draft: "final" })
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  requests[0]?.finish(false)
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({ sequence: 2, state: { draft: "final" } })
  requests[1]?.finish(true)
})
