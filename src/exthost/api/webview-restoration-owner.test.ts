// Persisted forms are private to the installation that created the panel.
import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

it("waits for the saved owner when another extension registers the same type", () => {
  const saved = { extensionId: "owner.A", viewType: "preview", title: "A", state: { secret: "A" } }
  const store = { load: () => [saved], save: vi.fn<(entries: unknown[], root?: string | null) => void>() }
  const host = new Webviews(vi.fn(), undefined, store)
  const a = vi.fn(), b = vi.fn()
  host.registerSerializer("preview", { deserializeWebviewPanel: b }, "/B", "owner.B")
  host.restore()
  expect(b).not.toHaveBeenCalled()
  // A normal save must retain the pending private entry as well.
  host.createPanel("other", "other", 1, {})
  expect(store.save.mock.calls.flatMap(([entries]) => entries)).toContainEqual(saved)
  host.registerSerializer("preview", { deserializeWebviewPanel: a }, "/A", "owner.A")
  expect(a).toHaveBeenCalledOnce()
  expect(a.mock.calls[0]?.[1]).toEqual(saved.state)
  expect(b).not.toHaveBeenCalled()
  host.dispose()
})

it("retains an unowned legacy form without disclosing it to a newly registered owner", () => {
  const saved = { viewType: "preview", title: "legacy", state: "private" }
  const store = { load: () => [saved], save: vi.fn() }
  const host = new Webviews(vi.fn(), undefined, store)
  const deserialize = vi.fn()
  host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, "/B", "owner.B")
  host.restore()
  expect(deserialize).not.toHaveBeenCalled()
  host.dispose()
  expect(store.save).toHaveBeenLastCalledWith([saved], null)
})
