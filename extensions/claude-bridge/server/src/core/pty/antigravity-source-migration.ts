// Moving a projection from one native file of a conversation to another:
// older versions projected transcript.jsonl, whose DONE rows are previews, and
// transcript_full.jsonl holds the same steps whole.
import { projectionSidecars } from './antigravity-step-commit'
import fs from 'node:fs'
import path from 'node:path'
import type { Cursor } from './antigravity-cursor'
import type { AntigravityEntry } from './antigravity-step-entries'
import { StepLedger, stepRecordLine } from './antigravity-step-ledger'

/** How a projection made only to compare names its entries. */
export interface Replay {
  legacyOffsets: boolean
  /** The step and entry each uuid stands for, whatever file it came from. */
  origins: Map<string, string>
}

/** A native file projected whole. */
interface Projected {
  cursor: Cursor
  ledger: StepLedger
  caughtUp: boolean
}

interface Migration {
  input: string
  output: string
  cursor: Cursor
  project(source: string, output: string, replay: Replay): Projected
}

const readRows = (file: string): AntigravityEntry[] =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

/** Keep non-native entries at their anchors. The old checkpoint remains
 * authoritative until the new projection and ledger both exist. */
export function migrateSource({ input, output, cursor, project }: Migration): { cursor: Cursor; ledger: StepLedger } {
  const temporary: string[] = []
  const replay = (source: string, suffix: string, legacyOffsets = false) => {
    const target = `${output}.migrate-${suffix}`
    const files = ['', ...projectionSidecars].map((end) => target + end)
    temporary.push(...files)
    for (const file of files) fs.rmSync(file, { force: true })
    const origins = new Map<string, string>()
    return { ...project(source, target, { origins, legacyOffsets }), origins, rows: readRows(target) }
  }
  try {
    if (!fs.existsSync(input)) throw new Error('Full native transcript unavailable for migration')
    const prior = cursor.source ?? path.join(path.dirname(input), 'transcript.jsonl')
    const old = replay(prior, 'old', true)
    const stable = replay(prior, 'stable')
    const full = replay(input, 'full')
    if (!full.caughtUp || (!full.rows.length && (old.rows.length || stable.rows.length)))
      throw new Error('Full native transcript incomplete for migration')
    const origins = new Map([...old.origins, ...stable.origins, ...full.origins])
    const { merged, parent } = splice(readRows(output), full.rows, origins, cursor.parent)
    const encoded = merged.map((entry) => JSON.stringify(entry) + '\n').join('')
    fs.writeFileSync(`${output}.migrate`, encoded, { mode: 0o600 })
    fs.renameSync(`${output}.migrate`, output)
    return {
      ledger: moveLedger(full.ledger, `${output}.steps`, parent),
      cursor: {
        ...full.cursor,
        source: input,
        output: Buffer.byteLength(encoded),
        parent: parent(full.cursor.parent),
        costUsd: cursor.costUsd,
        contextTokens: cursor.contextTokens,
        title: cursor.title,
        thinkingExpanded: cursor.thinkingExpanded,
      },
    }
  } finally {
    for (const file of temporary) fs.rmSync(file, { force: true })
  }
}

/** The full native entries with the entries of Bridge (`existing` without an
 *  origin) after the native entry they followed. `parent` is where an entry
 *  that continued from `uuid` continues from now. */
function splice(
  existing: AntigravityEntry[],
  full: AntigravityEntry[],
  origins: Map<string, string>,
  last: string | null,
): { merged: AntigravityEntry[]; parent: (uuid: string | null) => string | null } {
  const byIdentity = new Map(full.map((entry) => [origins.get(entry.uuid)!, entry]))
  const existingNative = new Map<string, AntigravityEntry>()
  const anchored = new Map<string | null, AntigravityEntry[]>()
  const retained = new Set<string>()
  let anchor: string | null = null
  for (const entry of existing) {
    const identity = origins.get(entry.uuid)
    if (identity) {
      if (byIdentity.has(identity)) anchor = identity
      existingNative.set(identity, entry)
    } else if (!retained.has(entry.uuid)) {
      retained.add(entry.uuid)
      const list = anchored.get(anchor) ?? []
      list.push(entry)
      anchored.set(anchor, list)
    }
  }
  // A syntactically complete prefix is still not the full source. Keep
  // the existing projection and cursor until every known native entry is
  // represented; a format migration must never masquerade as a rewind.
  if ([...existingNative.keys()].some((identity) => !byIdentity.has(identity)))
    throw new Error('Full native transcript incomplete for migration')
  const remap = (uuid: string | null) => (uuid && byIdentity.get(origins.get(uuid)!)?.uuid) || uuid
  const byUuid = new Map(existing.map((entry) => [entry.uuid, entry]))
  const chain = new Set<string>()
  for (let uuid = last; uuid && !chain.has(uuid); uuid = byUuid.get(uuid)?.parentUuid ?? null) chain.add(uuid)
  // Native parentage is authoritative. Retained Bridge chain entries are
  // spliced after their native anchor, including before newly discovered
  // turns which were never present in the old projection.
  const tails = new Map<string | null, string>()
  const parent = (uuid: string | null) => tails.get(remap(uuid)) ?? remap(uuid)
  const merged: AntigravityEntry[] = []
  const append = (entry: AntigravityEntry) => merged.push({ ...entry, parentUuid: parent(entry.parentUuid ?? null) })
  const observations = (identity: string | null, nativeUuid: string | null) => {
    for (const entry of anchored.get(identity) ?? []) {
      append(entry)
      if (chain.has(entry.uuid)) tails.set(nativeUuid, entry.uuid)
    }
  }
  observations(null, null)
  for (const entry of full) {
    const identity = origins.get(entry.uuid)!
    const compactMetadata = existingNative.get(identity)?.compactMetadata
    append(compactMetadata ? { ...entry, compactMetadata } : entry)
    observations(identity, entry.uuid)
  }
  return { merged, parent }
}

/** The ledger of the full source in the projection's place, with the parents
 *  the merge gave, page by page. */
function moveLedger(full: StepLedger, steps: string, parent: (uuid: string | null) => string | null): StepLedger {
  const fd = fs.openSync(`${steps}.next`, 'w', 0o600)
  try {
    for (const [index, record] of full.records())
      fs.writeSync(
        fd,
        stepRecordLine(index, record.parent === undefined ? record : { ...record, parent: parent(record.parent) }),
      )
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(`${steps}.next`, steps)
  return StepLedger.load(steps)
}
