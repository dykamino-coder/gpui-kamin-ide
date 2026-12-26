// Exercise incoming frames on the real endpoint without booting either host.
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { RpcFrame } from "./protocol.js"

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function link(role: "parent" | "child") {
  const { RpcEndpoint, monitorRpcActivity } = await import("./rpc.js")
  monitorRpcActivity(role)
  let receive!: (frame: RpcFrame) => void
  const endpoint = new RpcEndpoint({ post: vi.fn(), onFrame(fn) { receive = fn } })
  endpoint.handle("noop", () => true)
  return {
    event: () => { receive({ kind: "evt", channel: "changed", payload: null }) },
    request: () => { receive({ kind: "req", method: "noop", id: 1, params: [] }) },
  }
}

it("schedules no monitor callbacks during ten quiet minutes", async () => {
  const spy = vi.spyOn(globalThis, "setInterval")
  await link("parent")
  vi.advanceTimersByTime(600_000)
  expect(spy).not.toHaveBeenCalled()
})

it.each(["parent", "child"] as const)("logs a delayed RPC tick once with the %s role", async role => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const { request, event } = await link(role)
  request()
  vi.advanceTimersByTime(3000)
  event()
  expect(vi.getTimerCount()).toBe(1)
  vi.setSystemTime(Date.now() + 400)
  vi.advanceTimersByTime(1000)
  expect(log).not.toHaveBeenCalled()
  vi.setSystemTime(Date.now() + 401)
  vi.advanceTimersByTime(1000)
  expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`[loop блок ${role}] 401ms`))
})

it("stops after a burst and starts a fresh clock on the next event", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const { event } = await link("child")
  event()
  vi.advanceTimersByTime(4000)
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(600_000)
  event()
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(4000)
  expect(log).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
