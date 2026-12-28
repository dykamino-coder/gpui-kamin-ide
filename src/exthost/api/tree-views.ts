// Host-side TreeDataProvider registry (tree views). Mirrors the Webviews
// registry: extensions register a provider for a contributed view id; the
// renderer lazily pulls children over the WS and the host broadcasts a refresh
// when the provider fires onDidChangeTreeData.
//
// The element-handle problem: getChildren returns arbitrary `T` objects and
// getTreeItem(element) maps them — these can't cross the WS. The renderer only
// ever sees opaque handles (tree-nodes.ts) and passes them back to fetch a
// node's children; a refresh just re-fetches from the root.
import type { TreeNodeDto, TreeViewMetaDto } from "../../api/types.js"
import { DataTransfer } from "./classes-core.js"
import { Disposable, type EventEmitter } from "./shared.js"
import { asString, itemLabel, toDto, type TreeItemLike } from "./tree-item-dto.js"
import { TreeNodes, type Child } from "./tree-nodes.js"

type Broadcast = (channel: string, payload: unknown) => void
type ProviderResult<T> = T | undefined | null | Promise<T | undefined | null>

interface TreeDataProviderLike {
  getChildren: (element?: unknown) => ProviderResult<unknown[]>
  getTreeItem: (element: unknown) => TreeItemLike | Promise<TreeItemLike>
  onDidChangeTreeData?: (listener: (e: unknown) => void) => { dispose: () => void }
  /** Optional — enables deep `reveal` of a node whose ancestors aren't expanded. */
  getParent?: (element: unknown) => ProviderResult<unknown>
}

// Guard against a buggy getParent that never terminates (cycle / self-parent).
const MAX_DEPTH = 1000

const NOOP_TOKEN = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => { /* never fires */ } }) }

/** TreeDragAndDropController — handleDrag/handleDrop both run host-side, so the
 *  DataTransfer never crosses the WS (the renderer only sends source/target handles). */
interface DragController {
  dropMimeTypes?: readonly string[]
  dragMimeTypes?: readonly string[]
  handleDrag?: (source: readonly unknown[], dataTransfer: unknown, token: unknown) => void | Promise<void>
  handleDrop?: (target: unknown, dataTransfer: unknown, token: unknown) => void | Promise<void>
}

/** TreeView event emitters (createTreeView only; registerTreeDataProvider omits them). */
interface ViewEmitters {
  selection: EventEmitter<{ selection: readonly unknown[] }>
  expand: EventEmitter<{ element: unknown }>
  collapse: EventEmitter<{ element: unknown }>
  visibility: EventEmitter<{ visible: boolean }>
  /** onDidChangeCheckboxState — `items` is [element, TreeItemCheckboxState][]. */
  checkbox: EventEmitter<{ items: [unknown, number][] }>
}

interface ViewEntry {
  provider: TreeDataProviderLike
  nodes: TreeNodes
  changeSub: { dispose: () => void } | null
  emitters: ViewEmitters | null
  meta: TreeViewMetaDto
  dnd: DragController | null
  /** The DataTransfer the current drag's handleDrag populated, read on drop. */
  activeDrag: DataTransfer | null
}

const childOf = (element: unknown, item: TreeItemLike): Child => ({ element, id: asString(item.id), label: itemLabel(item) })

export class TreeViews {
  private readonly views = new Map<string, ViewEntry>()

  constructor(private readonly broadcast: Broadcast) {}

  /** registerTreeDataProvider (no emitters) or createTreeView (with emitters,
   *  and optionally a drag-and-drop controller). */
  register(viewId: string, provider: TreeDataProviderLike, emitters: ViewEmitters | null, dnd: DragController | null = null): Disposable {
    this.views.get(viewId)?.changeSub?.dispose()
    const entry: ViewEntry = { provider, nodes: new TreeNodes(), changeSub: null, emitters, meta: {}, dnd, activeDrag: null }
    entry.changeSub = provider.onDidChangeTreeData?.(() => {
      // Do NOT clear the nodes here: a refresh re-fetches top-down, and a deep
      // level can query its handle before the root has re-materialised it
      // (parallel re-fetch).
      this.broadcast("kamin:tree:changed", { viewId })
    }) ?? null
    this.views.set(viewId, entry)
    // Tell the renderer whether rows should be draggable (a view may be mounted
    // already when its extension is enabled at runtime).
    if (dnd) this.broadcast("kamin:tree:dnd", { viewId, enabled: true })
    return new Disposable(() => {
      entry.changeSub?.dispose()
      if (this.views.get(viewId) === entry) this.views.delete(viewId)
    })
  }

  /** Renderer pulls a node's children (root when handle is null/undefined —
   *  the WS serializes the renderer's `undefined` root arg to null). */
  async getChildren(viewId: string, handle?: string | null): Promise<TreeNodeDto[]> {
    const entry = this.views.get(viewId)
    if (!entry) return []
    // The renderer's root call passes no handle, which arrives as null over the
    // WS (JSON drops `undefined`) — treat null/undefined alike as "roots". A
    // provided-but-unknown handle is stale (survived a refresh) → return nothing.
    const parent = handle ?? undefined
    if (parent !== undefined && !entry.nodes.has(parent)) return []
    const elements = (await entry.provider.getChildren(parent === undefined ? undefined : entry.nodes.element(parent))) ?? []
    const items: TreeItemLike[] = []
    for (const element of elements) items.push(await entry.provider.getTreeItem(element))
    const handles = entry.nodes.setLevel(parent, items.map((item, i) => childOf(elements[i], item)))
    return items.map((item, i) => toDto(item, handles[i] ?? ""))
  }

  /** Renderer reports the user's selection (handles) → fire onDidChangeSelection. */
  reportSelection(viewId: string, handles: readonly string[]): void {
    const entry = this.views.get(viewId)
    if (!entry?.emitters) return
    entry.emitters.selection.fire({ selection: entry.nodes.elements(handles) })
  }

  reportExpansion(viewId: string, handle: string, expanded: boolean): void {
    const entry = this.views.get(viewId)
    const element = entry?.nodes.element(handle)
    if (!entry?.emitters || element === undefined) return
    ;(expanded ? entry.emitters.expand : entry.emitters.collapse).fire({ element })
  }

  reportVisibility(viewId: string, visible: boolean): void {
    this.views.get(viewId)?.emitters?.visibility.fire({ visible })
  }

  /** Renderer reports a checkbox toggle → fire onDidChangeCheckboxState with the
   *  [element, state] pair (VS Code's TreeCheckboxChangeEvent shape). */
  reportCheckbox(viewId: string, handle: string, state: number): void {
    const entry = this.views.get(viewId)
    const element = entry?.nodes.element(handle)
    if (!entry?.emitters || element === undefined) return
    entry.emitters.checkbox.fire({ items: [[element, state]] })
  }

  /** Whether this view has a drag-and-drop controller (renderer pulls on mount). */
  hasDnd(viewId: string): boolean {
    return this.views.get(viewId)?.dnd != null
  }

  /** A drag started on `sourceHandles`: run handleDrag, which populates a fresh
   *  DataTransfer we stash for the matching drop (both run host-side). */
  async handleDrag(viewId: string, sourceHandles: readonly string[]): Promise<void> {
    const entry = this.views.get(viewId)
    if (!entry?.dnd) return
    const source = entry.nodes.elements(sourceHandles)
    const dt = new DataTransfer()
    entry.activeDrag = dt
    await entry.dnd.handleDrag?.(source, dt, NOOP_TOKEN)
  }

  /** A drop on `targetHandle` (null = root): run handleDrop with the stashed
   *  DataTransfer, then clear it. The extension typically fires onDidChangeTreeData. */
  async handleDrop(viewId: string, targetHandle: string | null): Promise<void> {
    const entry = this.views.get(viewId)
    if (!entry?.dnd) return
    const target = targetHandle === null ? undefined : entry.nodes.element(targetHandle)
    const dt = entry.activeDrag ?? new DataTransfer()
    entry.activeDrag = null
    await entry.dnd.handleDrop?.(target, dt, NOOP_TOKEN)
  }

  /** createTreeView display props — merge a patch (undefined fields clear) and
   *  push to the renderer. `undefined` in a patch field is meaningful (the
   *  extension cleared it), so we assign rather than spread-skip. */
  setMeta(viewId: string, patch: { [K in keyof TreeViewMetaDto]?: TreeViewMetaDto[K] | undefined }): void {
    const entry = this.views.get(viewId)
    if (!entry) return
    // An undefined patch field clears it — rebuild without the key so the
    // broadcast DTO stays clean (absent = cleared, never explicit undefined).
    const merged = { ...entry.meta, ...patch }
    const meta: TreeViewMetaDto = {}
    if (merged.message !== undefined) meta.message = merged.message
    if (merged.title !== undefined) meta.title = merged.title
    if (merged.description !== undefined) meta.description = merged.description
    if (merged.badge !== undefined) meta.badge = merged.badge
    entry.meta = meta
    this.broadcast("kamin:tree:meta", { viewId, meta })
  }

  /** Current display props (renderer pulls on mount — a setMeta broadcast may
   *  have fired before the view was mounted). */
  getMeta(viewId: string): TreeViewMetaDto {
    return this.views.get(viewId)?.meta ?? {}
  }

  /** `TreeView.reveal`: select/scroll a node; `expandPath` tells the renderer
   *  which ancestors to open. An unknown node is looked for from the root down
   *  when the provider implements getParent, among the roots otherwise. */
  async reveal(viewId: string, element: unknown, options?: { select?: boolean; focus?: boolean; expand?: boolean | number }): Promise<void> {
    const entry = this.views.get(viewId)
    if (!entry) return
    const expandPath = await this.find(viewId, entry, element)
    const handle = expandPath?.pop()
    if (handle === undefined) return
    this.broadcast("kamin:tree:reveal", {
      viewId,
      handle,
      expandPath,
      // VS Code defaults: select true, focus false, expand false.
      select: options?.select !== false,
      focus: options?.focus === true,
      expand: options?.expand ?? false,
    })
  }

  /** The handles from the root down to this element. An extension may name its
   *  node by a new object: then the item tells which one it is, as in VS Code. */
  private async find(viewId: string, { provider, nodes }: ViewEntry, element: unknown): Promise<string[] | undefined> {
    const chain = [element]
    while (provider.getParent && nodes.handle(chain[0]) === undefined && chain.length < MAX_DEPTH) {
      const parent = await provider.getParent(chain[0])
      if (parent === undefined || parent === null) break
      chain.unshift(parent)
    }
    let path: string[] | undefined
    for (const node of chain) {
      const parent = path?.at(-1)
      let handle = nodes.handle(node)
      const item = handle === undefined && provider.getParent ? childOf(node, await provider.getTreeItem(node)) : undefined
      const named = (): string | undefined => item && nodes.named(parent, item)
      handle ??= named()
      if (handle === undefined) {
        await this.getChildren(viewId, parent)
        handle = nodes.handle(node) ?? named()
      }
      if (handle === undefined) return undefined
      path = nodes.path(handle)
    }
    return path
  }
}

export type { ViewEmitters, TreeDataProviderLike, DragController }
