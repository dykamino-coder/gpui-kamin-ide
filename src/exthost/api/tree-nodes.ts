// The nodes of one tree view that the window can name. Elements of a provider
// cannot cross the WS, so the window gets a handle for each.
//
// A handle stays with its node: `TreeItem.id` when the extension gives one, else
// the element itself, else the label under the same parent. So a provider that
// makes new objects on every call keeps its expanded and selected nodes.
//
// A level that is fetched again replaces what it held: nodes that are gone are
// forgotten with everything below them, and no node of a shown tree ever is.

interface Node {
  element: unknown
  parent: string | undefined
}

export interface Child {
  element: unknown
  id: string | undefined
  label: string
}

const byLabel = (parent: string | undefined, n: number, label: string): string => `${parent ?? ""}/${String(n)}:${label}`

export class TreeNodes {
  private readonly nodes = new Map<string, Node>()
  private readonly handles = new Map<unknown, string>()
  private readonly levels = new Map<string | undefined, readonly string[]>()

  has(handle: string): boolean {
    return this.nodes.has(handle)
  }

  element(handle: string): unknown {
    return this.nodes.get(handle)?.element
  }

  /** The elements of these handles, without those that are gone. */
  elements(handles: readonly string[]): unknown[] {
    return handles.map((h) => this.element(h)).filter((e) => e !== undefined)
  }

  handle(element: unknown): string | undefined {
    return this.handles.get(element)
  }

  /** A node by what its item says, for an element that was never seen. */
  named(parent: string | undefined, { id, label }: Pick<Child, "id" | "label">): string | undefined {
    const handle = id ?? byLabel(parent, 0, label)
    return this.nodes.has(handle) ? handle : undefined
  }

  /** The handles from the root down to this node. */
  path(handle: string): string[] {
    const path = new Set<string>()
    for (let h: string | undefined = handle; h !== undefined && !path.has(h); h = this.nodes.get(h)?.parent) path.add(h)
    return [...path].reverse()
  }

  /** The children of `parent` now, in order; returns their handles. */
  setLevel(parent: string | undefined, children: readonly Child[]): string[] {
    const taken = new Set<string>()
    const known = children.map(({ element, id }) => {
      const own = this.handles.get(element)
      const handle = id ?? (own !== undefined && this.nodes.get(own)?.parent === parent && !taken.has(own) ? own : undefined)
      if (handle !== undefined) taken.add(handle)
      return handle
    })
    const next = new Map<string, number>()
    const level = children.map(({ element, label }, i) => {
      let handle = known[i]
      if (handle === undefined) {
        let n = next.get(label) ?? 0
        while (taken.has((handle = byLabel(parent, n, label)))) n++
        next.set(label, n + 1)
        taken.add(handle)
      }
      this.set(handle, { element, parent })
      return handle
    })
    for (const handle of this.levels.get(parent) ?? []) if (!taken.has(handle)) this.forget(handle, parent)
    this.levels.set(parent, level)
    return level
  }

  private set(handle: string, node: Node): void {
    this.unlink(handle)
    this.nodes.set(handle, node)
    this.handles.set(node.element, handle)
  }

  private unlink(handle: string): void {
    const element = this.element(handle)
    if (this.handles.get(element) === handle) this.handles.delete(element)
  }

  /** Unless another level has taken the node meanwhile. */
  private forget(handle: string, parent: string | undefined): void {
    if (this.nodes.get(handle)?.parent !== parent) return
    this.unlink(handle)
    this.nodes.delete(handle)
    const below = this.levels.get(handle) ?? []
    this.levels.delete(handle)
    for (const child of below) this.forget(child, handle)
  }
}