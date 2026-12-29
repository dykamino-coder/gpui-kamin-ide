// Which node of a tree the window and the extension mean: handles over a refresh,
// and reveal of an element the host has never seen.
import { describe, expect, it, vi } from "vitest"
import { TreeViews } from "./tree-views.js"

interface El { name: string; parent?: string }
type Item = (el: El) => object

/** Makes new element objects on every call: `tree` maps a parent's name to its children. */
function view(tree: Record<string, string[]>, item: Item = ({ name }) => ({ label: name })) {
  const bc = vi.fn()
  const tv = new TreeViews(bc)
  tv.register("v", {
    getChildren: (el) => (tree[(el as El | undefined)?.name ?? ""] ?? []).map((name) => ({ name, ...(el ? { parent: (el as El).name } : {}) })),
    getTreeItem: (el) => item(el as El),
    getParent: (el) => {
      const { parent } = el as El
      if (parent === undefined) return undefined
      const above = Object.keys(tree).find((k) => tree[k]?.includes(parent))
      return { name: parent, ...(above ? { parent: above } : {}) }
    },
  }, null)
  const revealed = () => bc.mock.calls.filter((c) => c[0] === "kamin:tree:reveal").map((c) => c[1] as { handle: string; expandPath: string[] })
  const handles = async (parent?: string) => (await tv.getChildren("v", parent)).map((n) => n.handle)
  return { tv, revealed, handles }
}
const withId: Item = ({ name }) => ({ label: "same", id: `id-${name}` })

describe("reveal of a new object", () => {
  it.each([["the id", withId], ["the label", undefined]])("finds a deep node by %s, with nothing fetched", async (_, item) => {
    const { tv, revealed, handles } = view({ "": ["a", "b"], b: ["c"], c: ["d", "e"] }, item)
    await tv.reveal("v", { name: "e", parent: "c" })
    const [, b] = await handles()
    const [c] = await handles(b)
    const [, e] = await handles(c)
    expect(revealed()).toEqual([expect.objectContaining({ handle: e, expandPath: [b, c] })])
  })

  it("opens the parents of a node that is known already", async () => {
    const { tv, revealed, handles } = view({ "": ["a"], a: ["b"] }, withId)
    await handles((await handles())[0])
    await tv.reveal("v", { name: "b", parent: "a" })
    expect(revealed()[0]).toMatchObject({ handle: "id-b", expandPath: ["id-a"] })
  })

  it("finds a node added after the level was fetched, and nothing for one that is not there", async () => {
    const tree = { "": ["a"], a: ["b"] }
    const { tv, revealed, handles } = view(tree, withId)
    await handles((await handles())[0])
    tree.a.push("new")
    await tv.reveal("v", { name: "gone", parent: "a" })
    expect(revealed()).toEqual([])
    await tv.reveal("v", { name: "new", parent: "a" })
    expect(revealed()[0]).toMatchObject({ handle: "id-new", expandPath: ["id-a"] })
  })
})

describe("handles over a refresh", () => {
  it("stay with nodes made anew, also with equal labels", async () => {
    const tree = { "": ["x", "x", "y"], y: ["z"] }
    const { handles } = view(tree)
    const first = await handles()
    expect(new Set(first).size).toBe(3)
    const below = await handles(first[2])
    tree[""].unshift("new")
    const second = await handles()
    expect(second.slice(1)).toEqual(first)
    expect(await handles(first[2])).toEqual(below)
  })

  it("stay with an element whose label changed", async () => {
    const tv = new TreeViews(vi.fn())
    const [a, b] = [{ label: "a" }, { label: "b" }]
    tv.register("v", { getChildren: () => [a, b], getTreeItem: (el) => el as object }, null)
    const first = (await tv.getChildren("v")).map((n) => n.handle)
    ;[a.label, b.label] = ["b", "a (2)"]
    expect((await tv.getChildren("v")).map((n) => n.handle)).toEqual(first)
  })

  it("end with their node and everything below it, unless it moved", async () => {
    const tree: Record<string, string[]> = { "": ["a", "b"], a: ["c", "d"], c: ["e"], b: [] }
    const { tv, handles } = view(tree, withId)
    await handles()
    for (const h of ["id-a", "id-c", "id-b"]) await handles(h)
    tree.a = ["d"]
    tree.b = ["c"]
    await handles("id-b")
    await handles("id-a")
    expect(await handles("id-c")).toEqual(["id-e"])
    tree[""] = ["a"]
    await handles()
    expect(await tv.getChildren("v", "id-c")).toEqual([])
    expect(await tv.getChildren("v", "id-e")).toEqual([])
  })

  it("every node of a level of 20 000 can be opened", async () => {
    const names = Array.from({ length: 20_000 }, (_, i) => `n${String(i)}`)
    const { handles } = view({ "": names, n0: ["below"] })
    const [first] = await handles()
    expect(await handles(first)).toHaveLength(1)
  })
})