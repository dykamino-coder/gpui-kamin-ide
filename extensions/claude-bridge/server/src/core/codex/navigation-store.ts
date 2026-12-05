// One durable source and operation journal per native thread. Native prompt
// strings contain injected context and cannot be used as editable originals.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { NavigationDraft, NavigationPanel } from '../../shared/navigation'

export interface NavigationSource {
  draft: NavigationDraft
  files: Record<string, string>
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
  offer?: { requestId: string; draft: NavigationDraft; uncertain: boolean }
  view?: { panel: NavigationPanel; choices: Record<string, NavigationChoice>; cursors: Record<string, string> }
}

export function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, content, { mode: 0o600 })
  fs.renameSync(temp, file)
}
export function fingerprint(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export class NavigationStore {
  state: NavigationState
  constructor(readonly file: string) {
    this.state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { sources: {} }
  }
  update(change: (state: NavigationState) => void): void {
    const next = structuredClone(this.state)
    change(next)
    atomicWrite(this.file, JSON.stringify(next))
    this.state = next
  }
  remember(id: string, draft: NavigationDraft): void {
    if (this.state.sources[id]) return
    const files: Record<string, string> = {}
    for (const attachment of draft.attachments) {
      try {
        files[attachment.path] = fingerprint(attachment.path)
      } catch {
        /* Ineligible until the original is accessible. */
      }
    }
    this.update((state) => {
      state.sources[id] = { draft: structuredClone(draft), files }
    })
  }
  accepted(id: string, turnId: string): void {
    const source = this.state.sources[id]
    // A steered message belongs to the same turn but is never its boundary.
    if (!source || source.turnId) return
    const boundary = !Object.values(this.state.sources).some((item) => item.turnId === turnId)
    this.update((state) => {
      Object.assign(state.sources[id]!, { turnId, boundary })
    })
  }
  source(turnId: string): [string, NavigationSource] | undefined {
    return Object.entries(this.state.sources).find(
      ([, source]) => source.turnId === turnId && source.boundary !== false,
    )
  }
}
