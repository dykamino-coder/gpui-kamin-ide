import { expect, it, vi } from "vitest"
import { fixture } from "./webview-shim-fixture.js"

it.each([{ text: "last input" }, undefined])("hands off the latest committed snapshot %j past an outstanding POST", async latest => {
  const page = fixture()
  page.api.setState({ text: "first input" })
  await Promise.resolve()
  expect(page.requests).toHaveLength(1)
  page.api.setState(latest)
  page.handoff(7)
  const final = page.requests.find(r => r.url === "/__handoff")
  expect(final).toBeDefined()
  const snapshot = JSON.parse(final?.body ?? "{}") as Record<string, unknown>
  expect(snapshot).toMatchObject({ token: 7, document: 1, sequence: 3 })
  expect(snapshot.state).toEqual(latest)
  expect(() => page.api.setState("too late")).toThrow(/handing off/)
  page.requests[0]?.finish(false)
  await new Promise<void>(resolve => { queueMicrotask(resolve) })
  expect(page.requests).toHaveLength(2)
})

it("hands off the serialized setState value, and resumes the latest state if native cancels teardown", async () => {
  vi.useFakeTimers()
  try {
    const page = fixture()
    const state = { text: "committed" }
    page.api.setState(state)
    await vi.advanceTimersByTimeAsync(0)
    state.text = "mutation without setState"
    page.handoff(9)
    expect(JSON.parse(page.requests[1]?.body ?? "{}")).toMatchObject({ state: { text: "committed" } })
    page.requests[0]?.finish(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(page.requests).toHaveLength(2)
    page.cancelHandoff(8)
    expect(page.requests).toHaveLength(2)
    page.cancelHandoff(9)
    await vi.advanceTimersByTimeAsync(0)
    expect(JSON.parse(page.requests[2]?.body ?? "{}")).toMatchObject({ sequence: 3, state: { text: "committed" } })
    page.requests[2]?.finish(true)
    await vi.advanceTimersByTimeAsync(0)
  } finally { vi.useRealTimers() }
})
