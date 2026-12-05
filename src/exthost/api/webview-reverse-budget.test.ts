import { expect, it, vi } from "vitest"
import { fixture } from "./webview-shim-fixture.js"

it("terminates the document FIFO after bounded refusal and explicitly reports the failed sequence", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage("first")
    page.api.postMessage("must not overtake")
    for (let attempt = 0; attempt < 8; attempt++) {
      const request = page.requests[attempt]
      expect(request).toBeDefined()
      expect(JSON.parse(request?.body ?? "{}")).toMatchObject({ transportSequence: 1, msg: "first" })
      request?.finish(false)
      await vi.advanceTimersByTimeAsync(250)
    }
    const failure = page.requests[8]
    expect(JSON.parse(failure?.body ?? "{}")).toMatchObject({ __kaminTransportFailed: true, transportSequence: 1 })
    failure?.finish(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.requests).toHaveLength(9)
    expect(() => { page.api.postMessage("later") }).toThrow(/transport failed/)
  } finally { vi.useRealTimers() }
})

it("bounds a hung POST as well as explicit refusals, without delivering a different sequence", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage("hung")
    await vi.advanceTimersByTimeAsync(30_000)
    const messages = page.requests.map(r => JSON.parse(r.body) as Record<string, unknown>)
    expect(messages.filter(m => m.__kaminWebview)).toHaveLength(8)
    expect(messages.filter(m => m.__kaminWebview).every(m => m.transportSequence === 1)).toBe(true)
    expect(messages.some(m => m.__kaminTransportFailed === true)).toBe(true)
    expect(() => { page.api.postMessage("later") }).toThrow(/transport failed/)
  } finally { vi.useRealTimers() }
})

it("expires a hung response body, ignores its late success, and blocks listeners after failure", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    let finish!: (text: string) => void
    page.api.postMessage("body hung")
    page.requests[0]?.respond("ok", new Promise(resolve => { finish = resolve }))
    await vi.advanceTimersByTimeAsync(30_000)
    page.requests.at(-1)?.finish(true)
    await vi.advanceTimersByTimeAsync(0)
    const count = page.requests.length
    finish("ok")
    await vi.advanceTimersByTimeAsync(1000)
    page.deliver([{ owner: "owner", document: "document", sequence: 1, msg: "must not execute" }])
    expect(page.requests).toHaveLength(count)
    expect(page.delivered).toEqual([])
    expect(() => { page.api.postMessage("late") }).toThrow(/transport failed/)
  } finally { vi.useRealTimers() }
})

it("polls an accepted RPC without consuming its fault budget or overtaking it", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage("first")
    page.api.postMessage("second")
    for (let i = 0; i < 12; i++) {
      page.requests[i]?.respond(i === 11 ? "ok" : (i % 2 ? "busy" : "pending"))
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(JSON.parse(page.requests[12]?.body ?? "{}")).toMatchObject({ transportSequence: 2, msg: "second" })
    page.requests[12]?.finish(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(page.requests).toHaveLength(13)
  } finally { vi.useRealTimers() }
})

it("bounds permanent capacity refusal and retries the terminal notice until acknowledged", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.api.postMessage("waiting for capacity")
    for (let i = 0; i < 120; i++) {
      page.requests[i]?.respond("busy")
      await vi.advanceTimersByTimeAsync(250)
    }
    expect(JSON.parse(page.requests.at(-1)?.body ?? "{}")).toMatchObject({ __kaminTransportFailed: true })
    page.requests.at(-1)?.respond("busy")
    await vi.advanceTimersByTimeAsync(250)
    expect(JSON.parse(page.requests.at(-1)?.body ?? "{}")).toMatchObject({ __kaminTransportFailed: true })
    page.requests.at(-1)?.respond("ok")
    await vi.advanceTimersByTimeAsync(0)
    const count = page.requests.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.requests).toHaveLength(count)
  } finally { vi.useRealTimers() }
})

it("acknowledges 64 executed commands without waiting for a polling interval", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    page.deliver(Array.from({ length: 64 }, (_, i) => ({ owner: "owner", document: "document", sequence: i + 1, msg: i })))
    expect(page.delivered).toHaveLength(64)
    for (let i = 0; i < 64; i++) {
      expect(JSON.parse(page.requests[i]?.body ?? "{}")).toMatchObject({ msg: { __kaminAck: true, accepted: true, sequence: i + 1 } })
      page.requests[i]?.respond("pending")
      await vi.advanceTimersByTimeAsync(0)
      page.complete(i + 1)
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(page.requests).toHaveLength(64)
  } finally { vi.useRealTimers() }
})
