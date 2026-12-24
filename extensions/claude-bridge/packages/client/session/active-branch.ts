import { isMainChatUserEntry, isSubagentRecord, type TranscriptUserRow } from './transcript-roles.js'

export interface BranchRow extends TranscriptUserRow {
  uuid?: string
  parentUuid?: string | null
  __streaming?: boolean
}

/** UUIDs retained after rewinds in one ordered conversation segment.
 * A null result means there is no reliable branch filter. The caller still
 * applies its own visibility rules to service records and provisional rows. */
export function activeBranchIds(entries: readonly BranchRow[]): Set<string> | null {
  const byId = new Map<string, BranchRow>()
  const parents = new Set<string>()
  for (const row of entries) {
    if (!row.uuid || row.__streaming !== undefined) continue
    byId.set(row.uuid, row)
    if (row.parentUuid) parents.add(row.parentUuid)
  }
  // Synthetic events can fork the latest reply. Walk every main leaf so
  // these events never displace the person's question or the assistant.
  const chain = new Set<string>()
  for (const [uuid, row] of byId) {
    if (parents.has(uuid) || row.isSidechain) continue
    let current: BranchRow | undefined = row
    while (current?.uuid && !chain.has(current.uuid)) {
      chain.add(current.uuid)
      current = current.parentUuid ? byId.get(current.parentUuid) : undefined
    }
  }
  // Flat journals have no ancestry to prove a rewind. Still apply the
  // membership set above, which keeps child prompts out of the main chat.
  const abandoned = parents.size ? abandonedBranches(entries, byId) : new Set<string>()
  for (const uuid of abandoned) chain.delete(uuid)
  // If the segment was torn across pages, prefer a visible human prompt
  // over filtering on incomplete ancestry.
  for (const row of entries) {
    if (row.type === 'user' && !row.isSidechain && !row.isMeta && row.uuid &&
        !abandoned.has(row.uuid) && !chain.has(row.uuid)) return null
  }
  return chain.size ? chain : null
}

/** uuids of rewound-away branches: the subtree under every real prompt whose
 *  sibling prompt (same parent) is on the newest conversation's chain. Its file
 *  position does not matter: a later rewind can abandon a newer branch too. Only prompt
 *  siblings count; a hook attachment or system row forking the chain (CLI
 *  2.1.83) is not a rewind and keeps the multi-tip behaviour. */
function abandonedBranches(
  entries: readonly BranchRow[],
  byUuid: Map<string, BranchRow>,
): Set<string> {
  const out = new Set<string>()
  function add(map: Map<string, string[]>, key: string, id: string): void {
    const bucket = map.get(key)
    if (bucket) bucket.push(id)
    else map.set(key, [id])
  }
  const promptsByParent = new Map<string, string[]>()
  let leaf: BranchRow | undefined
  entries.forEach((e) => {
    if (e.__streaming !== undefined || typeof e.uuid !== 'string' || !byUuid.has(e.uuid)) return
    const p = e.parentUuid ?? ''
    if (isMainChatUserEntry(e)) add(promptsByParent, p, e.uuid)
    // A helper may finish on an abandoned branch after the user rewound.
    if ((e.type === 'user' || e.type === 'assistant') && !isSubagentRecord(e)) leaf = e
  })
  if (!leaf) return out
  // Most chats have no rewinds. Build descendant lists only for an actual fork.
  let forked = false
  for (const prompts of promptsByParent.values()) {
    if (prompts.length > 1) { forked = true; break }
  }
  if (!forked) return out
  const children = new Map<string, string[]>()
  for (const e of entries) {
    if (e.__streaming === undefined && typeof e.uuid === 'string' && e.parentUuid) add(children, e.parentUuid, e.uuid)
  }
  for (let cur: BranchRow | undefined = leaf, n = 0; cur && n <= entries.length; n++) {
    if (isMainChatUserEntry(cur)) {
      for (const sib of promptsByParent.get(cur.parentUuid ?? '') ?? []) {
        if (sib === cur.uuid) continue
        const stack = [sib]
        while (stack.length > 0) {
          const u = stack.pop()!
          if (out.has(u) || u === cur.uuid) continue
          out.add(u)
          const descendants = children.get(u)
          if (descendants) for (const child of descendants) stack.push(child)
        }
      }
    }
    cur = cur.parentUuid ? byUuid.get(cur.parentUuid) : undefined
  }
  return out
}
