// One durable source and operation journal per native thread. Native prompt
// strings contain injected context and cannot be used as editable originals.
import fs from 'node:fs'
import path from 'node:path'
import { parseNavigationDraft } from '@kamin/bridge-submissions/navigation'
import type { NavigationDraft, NavigationPanel } from '@kamin/bridge-submissions/navigation'

export interface NavigationSource {
  draft: NavigationDraft
  turnId?: string
  boundary?: boolean
}
export interface NavigationChoice {
  turnId: string
  baseline: string
  previous: string | null
  firstId: string
  cursor?: string
}
export interface NavigationIntent {
  requestId: string
  turnId: string
  baseline: string
  previous: string | null
  draft: NavigationDraft
  discarded: string[]
  confirmed?: boolean
}
export interface NavigationState {
  sources: Record<string, NavigationSource>
  intent?: NavigationIntent
  offer?: { requestId: string; draft: NavigationDraft; uncertain: boolean; claimedBy?: string }
  view?: { panel: NavigationPanel; choices: Record<string, NavigationChoice>; cursors: Record<string, string> }
}

export function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, content, { mode: 0o600 })
  fs.renameSync(temp, file)
}
export class NavigationStore {
  state: NavigationState
  private generation = 0
  constructor(readonly file: string) {
    this.state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { sources: {} }
    this.generation = (this.state as NavigationState & { generation?: number }).generation ?? 0
    delete (this.state as NavigationState & { generation?: number }).generation
    for (let index = 1; index <= this.generation; index++) {
      const record = JSON.parse(fs.readFileSync(path.join(`${file}.records`, String(index)), 'utf8'))
      Object.assign(this.state.sources, record.changed)
      for (const id of record.deleted) delete this.state.sources[id]
    }
  }
  update(change: (state: NavigationState) => void): void {
    // Originals are immutable records. Updating a receipt must not clone and
    // rewrite every earlier prompt (or every attachment preview).
    const next = { ...structuredClone({ ...this.state, sources: {} }), sources: { ...this.state.sources } }
    change(next)
    const generation = this.generation + 1
    const changed = Object.fromEntries(
      Object.entries(next.sources).filter(([id, source]) => !this.generation || source !== this.state.sources[id]),
    )
    const deleted = Object.keys(this.state.sources).filter((id) => !next.sources[id])
    // A failed pointer publication leaves an uncommitted record, overwritten
    // on retry. Neither prompt bodies nor the growing ID set are rewritten.
    atomicWrite(path.join(`${this.file}.records`, String(generation)), JSON.stringify({ changed, deleted }))
    atomicWrite(this.file, JSON.stringify({ ...next, sources: {}, generation }))
    this.generation = generation
    this.state = next
  }
  remember(id: string, draft: NavigationDraft): void {
    if (this.state.sources[id]) return
    this.update((state) => {
      state.sources[id] = { draft: parseNavigationDraft(draft)! }
      delete state.offer
      delete state.view
    })
  }
  accepted(id: string, turnId: string): void {
    const source = this.state.sources[id]
    // A steered message belongs to the same turn but is never its boundary.
    if (!source || source.turnId) return
    const boundary = !Object.values(this.state.sources).some((item) => item.turnId === turnId)
    this.update((state) => {
      state.sources[id] = { ...source, turnId, boundary }
    })
  }
  source(turnId: string): [string, NavigationSource] | undefined {
    return Object.entries(this.state.sources).find(
      ([, source]) => source.turnId === turnId && source.boundary !== false,
    )
  }
}
