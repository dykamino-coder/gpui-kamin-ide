// One activation result per extension id and registration: a re-registration
// waits for the retired one, and a dependency that is still activating is
// awaited rather than skipped.
import { describe, expect, it, vi } from "vitest"
import { ActivationManager } from "./activation-manager.js"

function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 10) })

describe("activation per registration", () => {
  it("starts a re-registered extension only after its retired activation settles", async () => {
    const m = new ActivationManager()
    const first = gate()
    const old = vi.fn(() => first.promise)
    const fresh = vi.fn(() => Promise.resolve())
    m.register({ id: "a", events: ["onCommand:a"], deps: [], activate: old })
    const firstRun = m.fireEvent("onCommand:a")
    await tick()
    m.unregister("a")
    m.register({ id: "a", events: ["onCommand:a"], deps: [], activate: fresh })
    const secondRun = m.fireEvent("onCommand:a")
    await tick()
    expect(fresh).not.toHaveBeenCalled()
    first.open()
    await Promise.all([firstRun, secondRun])
    expect(old).toHaveBeenCalledOnce()
    expect(fresh).toHaveBeenCalledOnce()
  })

  it("waits for a dependency that is still activating before activating the dependent", async () => {
    const m = new ActivationManager()
    const depGate = gate()
    const order: string[] = []
    m.register({ id: "dep", events: ["onCommand:dep"], deps: [], activate: async () => { await depGate.promise; order.push("dep") } })
    m.register({ id: "app", events: ["onCommand:app"], deps: ["dep"], activate: () => { order.push("app"); return Promise.resolve() } })
    const depRun = m.fireEvent("onCommand:dep")
    await tick()
    const appRun = m.fireEvent("onCommand:app")
    await tick()
    expect(order).toEqual([])
    depGate.open()
    await Promise.all([depRun, appRun])
    expect(order).toEqual(["dep", "app"])
  })

  it("does not activate a registration that is fired again while it activates", async () => {
    const m = new ActivationManager()
    const g = gate()
    const activate = vi.fn(() => g.promise)
    m.register({ id: "a", events: ["onCommand:a", "onLanguage:x"], deps: [], activate })
    const runs = [m.fireEvent("onCommand:a"), m.fireEvent("onLanguage:x")]
    g.open()
    await Promise.all(runs)
    expect(activate).toHaveBeenCalledOnce()
  })
})
