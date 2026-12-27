import { rewoundFrom, withRewinds } from './rewind-row.js'
import { isMainChatUserEntry, isSubagentRecord, type TranscriptUserRow } from './transcript-roles.js'

export interface BranchRow extends TranscriptUserRow {
  uuid?: string
  /** The rows folded into this one, its own uuid included. */
  __uuids?: string[]
  /** Null at the start of a chat; absent when the writer names no parent. */
  parentUuid?: string | null
  __streaming?: boolean
  subtype?: string
  timestamp?: string | undefined
  /** A row a plugin had the CLI store. */
  pluginRow?: { name?: unknown; data?: unknown }
  /** On a compact boundary: the last row of the conversation it summarises. */
  logicalParentUuid?: string | null
  compactMetadata?: {
    preservedSegment?: { anchorUuid?: string; tailUuid?: string }
    preservedMessages?: number | { uuids?: string[] }
  }
}

export interface BranchView {
  /** The rows to show, or null when there is no reliable branch filter. */
  active: Set<string> | null
  /** The rows the person rewound away from. */
  abandoned: ReadonlySet<string>
}

/** UUIDs retained after rewinds in one ordered conversation segment.
 * A null result means there is no reliable branch filter. The caller still
 * applies its own visibility rules to service records and provisional rows. */
export function activeBranchIds(entries: readonly BranchRow[]): Set<string> | null {
  return branchView(entries).active
}

/** `left`: rows a rewind is known to have left (branch-segments.ts). They are
 *  abandoned even when the row the rewind returned to is not in `entries`. */
export function branchView(rows: readonly BranchRow[], left: ReadonlySet<string> = new Set()): BranchView {
  const entries = withRewinds(rows)
  const byId = new Map<string, BranchRow>()
  const parents = new Set<string>()
  // Parents with several children ('' is the start of the chat): only there
  // can a rewind have left something.
  const forks = new Set<string>()
  let started = false
  for (const row of entries) {
    if (!row.uuid || row.__streaming !== undefined) continue
    byId.set(row.uuid, row)
    // A link can name a row that was folded into another one.
    for (const uuid of row.__uuids ?? []) if (!byId.has(uuid)) byId.set(uuid, row)
    if (!row.parentUuid) {
      if (started) forks.add('')
      started = true
    } else if (parents.has(row.parentUuid)) forks.add(row.parentUuid)
    else parents.add(row.parentUuid)
  }
  // Synthetic events can fork the latest reply. Walk every main leaf so
  // these events never displace the person's question or the assistant.
  const chain = new Set<string>()
  for (const [uuid, row] of byId) {
    if (uuid !== row.uuid || parents.has(uuid) || row.isSidechain) continue
    let current: BranchRow | undefined = row
    while (current?.uuid && !chain.has(current.uuid)) {
      chain.add(current.uuid)
      current = current.parentUuid ? byId.get(current.parentUuid) : undefined
    }
  }
  // Flat journals have no ancestry to prove a rewind. Still apply the
  // membership set above, which keeps child prompts out of the main chat.
  const abandoned = parents.size ? abandonedBranches(entries, byId, left, forks) : new Set<string>()
  for (const uuid of abandoned) chain.delete(uuid)
  // If the segment was torn across pages, prefer a visible human prompt
  // over filtering on incomplete ancestry.
  for (const row of entries) {
    if (row.type === 'user' && !row.isSidechain && !row.isMeta && row.uuid &&
        !abandoned.has(row.uuid) && !chain.has(row.uuid)) return { active: null, abandoned }
  }
  return { active: chain.size ? chain : null, abandoned }
}

/** The conversation goes on from the row's parent: with a message, or with a rewind to there. */
const goesOn = (row: BranchRow): boolean => isMainChatUserEntry(row) || rewoundFrom(row) !== undefined

/** uuids of rewound-away branches: the subtree under every real prompt whose
 *  sibling prompt (same parent) is on the newest conversation's chain. Its file
 *  position does not matter: a later rewind can abandon a newer branch too. Only prompt
 *  siblings count; a hook attachment or system row forking the chain (CLI
 *  2.1.83) is not a rewind and keeps the multi-tip behaviour. */
function abandonedBranches(
  entries: readonly BranchRow[],
  byUuid: Map<string, BranchRow>,
  left: ReadonlySet<string>,
  forks: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>()
  if (!forks.size && !left.size) return out
  function add(map: Map<string, string[]>, key: string, id: string): void {
    const bucket = map.get(key)
    if (bucket) bucket.push(id)
    else map.set(key, [id])
  }
  const promptsByParent = new Map<string, string[]>()
  let leaf: BranchRow | undefined
  entries.forEach((e) => {
    if (e.__streaming !== undefined || typeof e.uuid !== 'string' || !byUuid.has(e.uuid)) return
    // A prompt that names no parent proves nothing; null is the start of the chat.
    if (e.parentUuid !== undefined && forks.has(e.parentUuid ?? '') && goesOn(e)) add(promptsByParent, e.parentUuid ?? '', e.uuid)
    // A helper may finish on an abandoned branch after the user rewound.
    if ((e.type === 'user' || e.type === 'assistant' || rewoundFrom(e) !== undefined) && !isSubagentRecord(e)) leaf = e
  })
  if (!leaf) return out
  // Most chats have no rewinds. Build descendant lists only for an actual fork.
  let forked = left.size > 0
  for (const prompts of promptsByParent.values()) {
    if (prompts.length > 1) { forked = true; break }
  }
  if (!forked) return out
  const children = new Map<string, string[]>()
  for (const e of entries) {
    if (e.__streaming === undefined && typeof e.uuid === 'string' && e.parentUuid) add(children, byUuid.get(e.parentUuid)?.uuid ?? e.parentUuid, e.uuid)
  }
  const kept = new Set<string>()
  for (let cur: BranchRow | undefined = leaf; cur?.uuid && !kept.has(cur.uuid);) {
    kept.add(cur.uuid)
    if (cur.parentUuid !== undefined && goesOn(cur)) {
      for (const sib of promptsByParent.get(cur.parentUuid ?? '') ?? []) {
        if (sib === cur.uuid) continue
        const stack: string[] = [sib]
        while (stack.length > 0) {
          const u: string = stack.pop()!
          if (out.has(u) || u === cur.uuid) continue
          out.add(u)
          const descendants = children.get(u)
          if (descendants) for (const child of descendants) stack.push(child)
        }
      }
    }
    cur = cur.parentUuid ? byUuid.get(cur.parentUuid) : undefined
  }
  // The newest reply and what led to it stay, whatever the positions say.
  for (const uuid of left) if (!kept.has(uuid)) out.add(uuid)
  return out
}
