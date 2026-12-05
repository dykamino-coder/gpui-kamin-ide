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

it("restores an unowned legacy form with its sole registered owner without a chooser", async () => {
  const saved = { viewType: "preview", title: "legacy", state: "private" }
  const host = new Webviews(vi.fn(), undefined, { load: () => [saved], save: vi.fn() })
  const deserialize = vi.fn()
  host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, "/B", "owner.B")
  host.restore()
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(deserialize).toHaveBeenCalledWith(expect.anything(), "private")
  expect(saved).toHaveProperty("extensionId", "owner.B")
  host.dispose()
})

it("retains an ambiguous legacy form without a chooser", async () => {
  const saved = { viewType: "preview", title: "legacy", state: "private" }
  const store = { load: () => [saved], save: vi.fn() }
  const host = new Webviews(vi.fn(), undefined, store)
  const deserialize = vi.fn()
  host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, "/B", "owner.B")
  host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, "/C", "owner.C")
  host.restore()
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(deserialize).not.toHaveBeenCalled()
  host.dispose()
  expect(store.save).toHaveBeenLastCalledWith([saved], null)
})

it.each([1, 2, 3])("selects the legacy owner correctly among %i candidate(s)", async count => {
  const saved = { viewType: "preview", title: "legacy", state: "private" }
  const save = vi.fn()
  const choose = vi.fn((_entry: unknown, owners: string[]) => Promise.resolve(owners.at(-1)))
  const host = new Webviews(vi.fn(), undefined, { load: () => [saved], save }, choose)
  const serializers = Array.from({ length: count }, (_, i) => {
    const deserialize = vi.fn()
    host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, `/owner${i}`, `owner.${i}`)
    return deserialize
  })
  host.restore()
  expect(serializers.every(fn => fn.mock.calls.length === 0)).toBe(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  if (count === 1) expect(choose).not.toHaveBeenCalled()
  else {
    expect(choose).toHaveBeenCalledOnce()
    expect(choose.mock.calls[0]?.[1]).toHaveLength(count)
  }
  expect(serializers.at(-1)).toHaveBeenCalledWith(expect.anything(), "private")
  if (count > 1) expect(serializers[0]).not.toHaveBeenCalled()
  host.dispose()
})

it("keeps a cancelled legacy choice on disk without automatic disclosure", async () => {
  const saved = { viewType: "preview", title: "legacy", state: "private" }
  const save = vi.fn(), deserialize = vi.fn(), choose = vi.fn(() => Promise.resolve(undefined))
  const host = new Webviews(vi.fn(), undefined, { load: () => [saved], save }, choose)
  host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, "/B", "owner.B")
  host.registerSerializer("preview", { deserializeWebviewPanel: deserialize }, "/C", "owner.C")
  host.restore()
  await new Promise<void>(resolve => setImmediate(resolve))
  host.restore()
  expect(choose).toHaveBeenCalledOnce()
  expect(deserialize).not.toHaveBeenCalled()
  host.dispose()
  expect(save).toHaveBeenLastCalledWith([saved], null)
})
