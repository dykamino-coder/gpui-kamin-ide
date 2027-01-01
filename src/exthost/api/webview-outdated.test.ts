import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Outdated } from "./webview-outdated.js"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it.each(["false", "reject", "throw"])("retries a current marker after %s without another update", async failure => {
  const post = vi.fn(() => Promise.resolve(true)).mockImplementationOnce(() => {
    if (failure === "throw") throw new Error("closed")
    return failure === "reject" ? Promise.reject(new Error("closed")) : Promise.resolve(false)
  })
  const page = new Outdated(vi.fn(), post)
  page.set(true)
  page.set(false)
  await vi.advanceTimersByTimeAsync(500)
  expect(post.mock.calls).toEqual([[{ __kaminCurrent: 1 }], [{ __kaminCurrent: 1 }]])
  page.set(false)
  expect(post).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it("a disposed page cancels retries and ignores late refusals", async () => {
  for (const during of [true, false]) {
    const post = vi.fn(() => Promise.resolve(false))
    const page = new Outdated(vi.fn(), post)
    page.set(true)
    page.set(false)
    if (!during) await Promise.resolve()
    page.dispose()
    await vi.advanceTimersByTimeAsync(1000)
    expect(post).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  }
})

it("another false after refusal retries immediately, never twice in flight", async () => {
  const post = vi.fn(() => Promise.resolve(false))
  const page = new Outdated(vi.fn(), post)
  page.set(true)
  page.set(false)
  page.set(false)
  expect(post).toHaveBeenCalledTimes(1)
  await Promise.resolve()
  page.set(false)
  expect(post).toHaveBeenCalledTimes(2)
  page.set(true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(post).toHaveBeenCalledTimes(2)
})

for (const first of [0, 1]) for (const old of [true, false]) for (const newest of [true, false]) {
  it(`marker ${first + 1} settles first, accepted ${old}/${newest}`, async () => {
    const marks: number[] = []
    const replies: ((ok: boolean) => void)[] = []
    const post = vi.fn(() => new Promise<boolean>(resolve => replies.push(resolve)))
    const page = new Outdated(mark => marks.push(mark), post)
    for (let i = 0; i < 2; i++) { page.set(true); page.set(false) }
    for (const i of [first, 1 - first]) {
      replies[i]?.(i === 0 ? old : newest)
      await Promise.resolve()
    }
    await vi.advanceTimersByTimeAsync(500)
    expect(marks).toEqual([1, 2])
    expect(post.mock.calls).toEqual((newest ? [1, 2] : [1, 2, 2]).map(__kaminCurrent => [{ __kaminCurrent }]))
    if (!newest) replies[2]?.(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(vi.getTimerCount()).toBe(0)
  })
}
