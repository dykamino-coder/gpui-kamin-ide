// Every refused post leaves a line in the host log saying which page, which
// document and why: a page that is refused everything must be explainable from
// host.log alone (before, three refusal paths returned false without a word).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebviewPostQueue, type PostTarget } from "./webview-post-queue.js"

let lines: string[] = []
let restore = (): void => undefined

beforeEach(() => {
  lines = []
  const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  })
  restore = () => { write.mockRestore() }
})
afterEach(() => { restore() })

/** The refusal lines logged so far, parsed. */
const refusals = () => lines
  .filter(line => line.startsWith("[webview] post refused "))
  .map(line => JSON.parse(line.slice("[webview] post refused ".length)) as Record<string, unknown>)

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

function queue() {
  const sent: { id: string; target: PostTarget }[] = []
  const posts = new WebviewPostQueue((channel, payload) => {
    if (channel !== "kamin:webview:post") return
    for (const group of (payload as { batch: { targets: Record<string, PostTarget> }[] }).batch)
      for (const [id, target] of Object.entries(group.targets)) sent.push({ id, target })
  })
  return { posts, sent }
}

describe("refused posts say why", () => {
  it("a post to a failed document: the first refusal says why, then 10, 100... with the count", async () => {
    const { posts } = queue()
    posts.failDocument("owner-1", "g:1", "page closing")
    for (let n = 0; n < 100; n++) await expect(posts.enqueue("view-1", { n }, "owner-1", "g:1")).resolves.toBe(false)
    expect(refusals()).toEqual([
      { view: "view-1", owner: "owner-1", document: "g:1", reason: "document failed: page closing" },
      { view: "view-1", owner: "owner-1", document: "g:1", reason: "document failed: page closing", refused: 10 },
      { view: "view-1", owner: "owner-1", document: "g:1", reason: "document failed: page closing", refused: 100 },
    ])
  })

  it("names a transport failure as the reason, and a revived document is not refused", async () => {
    const { posts } = queue()
    posts.failDocument("owner-1", "g:1", "transport failed")
    await expect(posts.enqueue("view-1", "one", "owner-1", "g:1")).resolves.toBe(false)
    expect(refusals()).toEqual([{ view: "view-1", owner: "owner-1", document: "g:1", reason: "document failed: transport failed" }])
    posts.revive("owner-1", "g:1")
    void posts.enqueue("view-1", "two", "owner-1", "g:1")
    await tick()
    expect(refusals()).toHaveLength(1)
  })

  it("a message that cannot be serialized", async () => {
    const { posts } = queue()
    await expect(posts.enqueue("view-1", { big: 1n }, "owner-1", "g:1")).resolves.toBe(false)
    const [line, ...rest] = refusals()
    expect(rest).toEqual([])
    expect(line).toMatchObject({ view: "view-1", owner: "owner-1", document: "g:1" })
    expect(line?.reason).toMatch(/^not serializable: /)
  })

  it("a post the shell or the page refused, with its sequence; an accepted one says nothing", async () => {
    const { posts, sent } = queue()
    const refused = posts.enqueue("view-1", "one", "owner-1", "g:1")
    const accepted = posts.enqueue("view-1", "two", "owner-1", "g:1")
    await tick()
    const [first, second] = sent
    if (!first || !second) throw new Error(`expected two posts on the wire, got ${sent.length}`)
    posts.acknowledge(first.id, first.target, false)
    posts.acknowledge(second.id, second.target, true)
    await expect(refused).resolves.toBe(false)
    await expect(accepted).resolves.toBe(true)
    expect(refusals()).toEqual([{ view: "view-1", owner: "owner-1", document: "g:1", reason: "refused by the shell or the page", sequence: 1 }])
  })
})
