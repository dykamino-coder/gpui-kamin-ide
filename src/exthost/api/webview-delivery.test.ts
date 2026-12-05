// Delivery contracts shared by editor panels and contributed views.
import { expect, it, vi } from "vitest"
import { WebviewPostQueue } from "./webview-post-queue.js"

const turn = () => new Promise<void>(resolve => setImmediate(resolve))

it("waits for JavaScript acceptance, not a successful broadcast", async () => {
  const queue = new WebviewPostQueue(vi.fn())
  let settled = false
  const pending = queue.enqueue("a", { final: true }).then(() => { settled = true })
  await turn()
  try { expect(settled).toBe(false) }
  finally { queue.purge("a"); await pending }
})

it("preserves each recipient's order when shared payloads fan out differently", async () => {
  const broadcast = vi.fn()
  const queue = new WebviewPostQueue(broadcast)
  const a = { value: "A" }, b = { value: "B" }
  const pending = [queue.enqueue("one", a), queue.enqueue("two", b), queue.enqueue("one", b), queue.enqueue("two", a)]
  await turn()
  try {
    const groups = (broadcast.mock.calls[0]?.[1] as { batch: { ids: string[]; msg: unknown }[] }).batch
    expect(groups.filter(group => group.ids.includes("two")).map(group => group.msg)).toEqual([b, a])
  } finally { queue.purge("one"); queue.purge("two"); await Promise.all(pending) }
})

it("rejects an oversized UTF-8 message before putting it on the transport", async () => {
  const broadcast = vi.fn()
  const queue = new WebviewPostQueue(broadcast)
  const pending = queue.enqueue("a", "界".repeat(400_000))
  await turn()
  queue.purge("a")
  expect(await pending).toBe(false)
  expect(broadcast).not.toHaveBeenCalled()
})

it("isolates controls and cancellation for two owners of the same view id", async () => {
  const broadcast = vi.fn()
  const queue = new WebviewPostQueue(broadcast)
  const oldPost = queue.enqueue("view", "old", "project-A", "a")
  await turn()
  const newPost = queue.enqueue("view", "new", "project-B", "b")
  queue.broadcastAfterPosts("html", { id: "view", owner: "project-B" })
  const groups = broadcast.mock.calls.flatMap(([, payload]) =>
    (payload as { batch?: { targets: Record<string, { owner: string; document: string; sequence: number }> }[] }).batch ?? [])
  const target = groups.map(group => group.targets.view).find(target => target?.owner === "project-B")
  if (!target) throw new Error("project-B post was not emitted")
  expect(broadcast.mock.calls.filter(([channel]) => channel === "html")).toHaveLength(0)
  queue.acknowledge("view", target, true)
  expect(await newPost).toBe(true)
  expect(broadcast.mock.calls.filter(([channel]) => channel === "html")).toHaveLength(1)
  queue.purge("project-A")
  expect(await oldPost).toBe(false)
})
