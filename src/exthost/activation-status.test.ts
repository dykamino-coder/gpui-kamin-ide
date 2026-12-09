// H23 — an activation past its limit is not stopped, but the user sees which
// extension is still activating and for how long (the host's status bar).
import { afterEach, describe, expect, it, vi } from "vitest"
import { ActivationManager } from "./activation-manager.js"
import { StatusBar } from "./api/status-bar.js"

const LIMIT_MS = 10_000
const SECOND_MS = 1000

afterEach(() => { vi.useRealTimers() })

function statusBar(): { bar: StatusBar, shown: () => string[] } {
  const items = new Map<string, string>()
  const bar = new StatusBar((channel, payload) => {
    const item = payload as { id: string, text?: string }
    if (channel === "kamin:statusBar:update") items.set(item.id, item.text ?? "")
    if (channel === "kamin:statusBar:remove") items.delete(item.id)
  })
  return { bar, shown: () => [...items.values()] }
}

describe("slow activation status (H23)", () => {
  it("shows who is still activating and for how long, then clears", async () => {
    vi.useFakeTimers()
    const { bar, shown } = statusBar()
    const m = new ActivationManager(bar)
    let finish = (): void => { /* set below */ }
    const activate = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    m.register({ id: "pub.slow", events: ["*"], deps: [], activate })
    const startup = m.activateStartup([])
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1)
    expect(shown()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await startup // startup stops waiting; the extension keeps activating
    expect(shown()).toEqual(["$(sync) Activating pub.slow · 10s"])
    await vi.advanceTimersByTimeAsync(SECOND_MS)
    expect(shown()).toEqual(["$(sync) Activating pub.slow · 11s"])
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(shown()).toEqual([])
    expect(activate).toHaveBeenCalledOnce()
  })

  it("reports nothing for an activation inside the limit", async () => {
    vi.useFakeTimers()
    const { bar, shown } = statusBar()
    const m = new ActivationManager(bar)
    m.register({ id: "pub.fast", events: ["*"], deps: [], activate: () => Promise.resolve() })
    await m.activateStartup([])
    await vi.advanceTimersByTimeAsync(LIMIT_MS * 2)
    expect(shown()).toEqual([])
  })
})
