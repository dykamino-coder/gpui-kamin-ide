import type { ChatRow, ChatBlock } from './chat-row.js'
import { AskedQuestions } from './asked-questions.js'
import { unfinishedCall } from './unfinished-calls.js'

/** tool_use_id → the result that came back for it. */
export interface ToolResult {
  content: string | ChatBlock[]
  isError: boolean
  fullLen?: number | undefined
  /** The CLI recorded no result: `content` says why, in words for the person. */
  unfinished?: true
  /** A question or a plan whose call had ended: the answer is a later message. */
  answeredLater?: true
}
export type ToolResultMap = Map<string, ToolResult>

/** Count payload characters without encoding a second copy of the media. */
export function resultChars(content: ToolResult['content']): number {
  if (typeof content === 'string') return content.length
  let total = 0
  for (const block of content) {
    const source = block.source
    total += block.text?.length ?? block.tool_name?.length ?? 0
    if (source?.type === 'base64') total += source.data?.length ?? 0
    if (source?.type === 'url') total += source.url?.length ?? 0
  }
  return total
}

function resultContent(value: ChatBlock['content']): ToolResult['content'] {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return value == null ? '' : JSON.stringify(value)
  // Committed blocks are immutable. Keep images and tool references by
  // identity, so opening a result needs neither JSON.stringify nor JSON.parse.
  if (value.some(c => c.type === 'image' || c.type === 'attachment' || c.type === 'tool_reference')) return value
  return value.map(c => c.text || JSON.stringify(c)).join('\n')
}

/** Fold a RANGE of entries into an existing map.
 *
 *  Rebuilding the whole map is O(history) AND re-creates the text of every tool
 *  result — on a 23k-entry session a heap sampler measured 200MB allocated in a
 *  single window doing exactly this, because a structure bump (every arriving
 *  entry) triggered a full rebuild. Appends can extend the map in place instead,
 *  which is what makes the cost proportional to what actually arrived. */
function foldToolResultDelta(map: ToolResultMap, entries: ChatRow[], from: number, end = entries.length, asked?: AskedQuestions): number | undefined {
  let delta: number | undefined
  for (let i = from; i < end; i++) {
    const entry = entries[i]
    if (entry) asked?.read(entry)
    if (!entry || entry.type !== 'user') continue
    const content = entry.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content as ChatBlock[]) {
      if (block.type !== 'tool_result' || !block.tool_use_id) continue
      const recorded = resultContent(block.content)
      const isError = block.is_error === true
      const unfinished = typeof recorded === 'string' ? unfinishedCall(recorded, isError) : undefined
      const value = unfinished ?? recorded
      const prev = map.get(block.tool_use_id)
      if (!prev || prev.content !== value || prev.isError !== isError || prev.fullLen !== block._fullLen) {
        map.set(block.tool_use_id, { content: value, isError, fullLen: block._fullLen, ...(unfinished ? { unfinished: true } : {}) })
        delta = (delta ?? 0) + resultChars(value) - (prev ? resultChars(prev.content) : 0)
      }
    }
  }
  return delta
}

/** Settles the questions whose answer came after their call ended. As the fold: the change in characters. */
function settleQuestions(map: ToolResultMap, asked: AskedQuestions): number | undefined {
  let delta: number | undefined
  asked.settle(map, (id, result) => {
    delta = (delta ?? 0) + resultChars(result.content) - resultChars(map.get(id)!.content)
    map.set(id, result)
  })
  return delta
}

export function foldToolResultsInto(map: ToolResultMap, entries: ChatRow[], from = 0): boolean {
  return foldToolResultDelta(map, entries, from) !== undefined
}

export function buildToolResultMap(entries: ChatRow[]): ToolResultMap {
  const map: ToolResultMap = new Map()
  const asked = new AskedQuestions()
  foldToolResultDelta(map, entries, 0, entries.length, asked)
  settleQuestions(map, asked)
  return map
}

/** The tool-result map spans the FULL history and holds the text of every tool
 *  result — on a session full of file reads and greps that is the single largest
 *  structure the chat keeps. It used to be built inside each segment model, so a
 *  session with several compact segments kept up to MAX_ENTRIES copies of the
 *  SAME data, and every structure bump rebuilt it from scratch. A heap sampler
 *  run on a real session showed it as the top named allocation site, tens of MB
 *  per window, with the shared renderer climbing past 4GB and the panels dying
 *  with OUT_OF_MEMORY in a loop.
 *
 *  One map per tab, rebuilt only when that tab's structure actually changes. */
export interface ToolResultsEntry {
  structureVersion: number
  map: ToolResultMap | undefined
  totalChars: number
  capped: boolean
  revision: number
  /** How many entries are already folded in, and the identity of the last one.
   *  A new entries array whose prefix ends in that SAME object is an append, so
   *  only the tail needs folding. Sharing the map across segments removed the
   *  duplicate copies, but the rebuild remained O(history) per structure bump —
   *  which on a 23k-entry session was still 200MB of allocation per window. */
  builtUpTo: number
  lastEntry: ChatRow | undefined
  asked: AskedQuestions
}

let nextRevision = 0
/** A couple of live tabs' worth; the rest rebuild on demand. Bounded because
 *  each entry can be tens of MB. */
const MAX_TOOL_RESULT_TABS = 3

/** Hard ceiling on the total tool-result TEXT held for one tab, in UTF-16 chars
 *  (~2 bytes each, so ~48MB). This map holds the full body of every tool result
 *  over the WHOLE history — on a marathon session full of file reads and greps
 *  it is the single largest structure the chat keeps, and with the active tab
 *  never evicted it grew until the shared renderer hit its ~4GB heap ceiling and
 *  died with OUT_OF_MEMORY. The chat only ever RENDERS the recent tail, so a
 *  scrolled-off old result is not on screen; evicting oldest-first keeps every
 *  visible result full and drops only history that isn't being shown. */
const MAX_TOOL_RESULT_CHARS = 24_000_000

/** Evict oldest map entries (Map preserves insertion = chronological order)
 *  until the total content length is within the cap. Returns the new total. */
function capToolResultMap(map: ToolResultMap, total: number): number {
  if (total <= MAX_TOOL_RESULT_CHARS) return total
  for (const [id, v] of map) {
    if (total <= MAX_TOOL_RESULT_CHARS) break
    total -= resultChars(v.content)
    map.delete(id)
  }
  return total
}

/** Index just past the last COMMITTED entry — i.e. length minus the trailing
 *  streaming stub(s). The tool-result map is a fold of USER tool_result entries;
 *  a live assistant stub (which carries no tool_result and is REPLACED by a fresh
 *  object on every content_block boundary) never contributes to it. Anchoring the
 *  append fast-path on the last COMMITTED entry instead of the literal last one is
 *  the whole fix: with the old anchor, every boundary swapped the tail object, the
 *  identity check failed, and the WHOLE map was rebuilt — on a tool-heavy session
 *  that is hundreds of MB of string re-allocation per boundary, i.e. the freeze. */
function committedCount(entries: ChatRow[]): number {
  let n = entries.length
  while (n > 0 && entries[n - 1]!.__streaming !== undefined) n--
  return n
}

/** How many rows were put in front of a chat's rows between two of its structure
 *  versions, when that is all that changed; else 0. */
export type PrependedSince = (tabId: string, since: number, version: number) => number

/** The results of the calls of several chats, one map a chat. */
export class ToolResults {
  private readonly byTab = new Map<string, ToolResultsEntry>()

  constructor(private readonly prependedSince: PrependedSince = () => 0) {}

  get(
    tabId: string,
    currentEntries: ChatRow[],
    structureVersion: number,
  ): Pick<ToolResultsEntry, 'map' | 'totalChars' | 'revision'> {
    const hit = this.byTab.get(tabId)
    if (hit && hit.structureVersion === structureVersion) {
      this.byTab.delete(tabId); this.byTab.set(tabId, hit) // refresh LRU
      return hit
    }
    // Append fast path: committed entries are immutable, so if the array still
    // holds the SAME COMMITTED anchor at `builtUpTo - 1`, everything up to it is
    // unchanged and only the tail (new committed entries + skipped stubs) needs
    // folding. Anchoring on the last committed entry — not the literal last one —
    // is what makes a streaming boundary (which only swaps the trailing stub) reuse
    // the map instead of rebuilding it. A prepend moves the anchor and is
    // handled below only when the store verified the old window stayed intact.
    if (hit?.map && hit.builtUpTo > 0 && currentEntries.length >= hit.builtUpTo
      && currentEntries[hit.builtUpTo - 1] === hit.lastEntry) {
      const folded = foldToolResultDelta(hit.map, currentEntries, hit.builtUpTo, currentEntries.length, hit.asked)
      const settled = settleQuestions(hit.map, hit.asked)
      const delta = folded === undefined ? settled : folded + (settled ?? 0)
      // Zero also means a change: replacing text or flipping isError can cost no characters.
      if (delta !== undefined) {
        hit.capped ||= hit.totalChars + delta > MAX_TOOL_RESULT_CHARS
        hit.totalChars = capToolResultMap(hit.map, hit.totalChars + delta)
        hit.revision = ++nextRevision
      }
      hit.structureVersion = structureVersion
      const committed = committedCount(currentEntries)
      hit.builtUpTo = committed
      hit.lastEntry = committed > 0 ? currentEntries[committed - 1] : undefined
      this.byTab.delete(tabId); this.byTab.set(tabId, hit)
      return hit
    }
    // Keep chronological insertion order for eviction, with the latest value
    // for repeated IDs. A capped cache cannot prove what an older ID replaced.
    const added = hit?.map && !hit.capped ? this.prependedSince(tabId, hit.structureVersion, structureVersion) : 0
    let map: ToolResultMap | undefined = currentEntries.length ? new Map() : undefined
    const asked = new AskedQuestions()
    let chars = map ? foldToolResultDelta(map, currentEntries, 0, added || currentEntries.length, asked) ?? 0 : 0
    if (added && map && hit?.map) {
      chars += hit.totalChars
      asked.append(hit.asked)
      if (!map.size) map = hit.map
      else {
        for (const [id, result] of hit.map) {
          const earlier = map.get(id)
          if (earlier) chars -= resultChars(earlier.content)
          map.set(id, result)
        }
      }
    }
    const settled = map && settleQuestions(map, asked)
    chars += settled ?? 0
    const totalChars = map ? capToolResultMap(map, chars) : 0
    const committed = committedCount(currentEntries)
    const entry: ToolResultsEntry = {
      structureVersion,
      map,
      totalChars,
      capped: totalChars < chars,
      revision: hit && map === hit.map && settled === undefined ? hit.revision : ++nextRevision,
      builtUpTo: committed,
      lastEntry: committed > 0 ? currentEntries[committed - 1] : undefined,
      asked,
    }
    this.byTab.delete(tabId)
    this.byTab.set(tabId, entry)
    while (this.byTab.size > MAX_TOOL_RESULT_TABS) {
      const oldest = this.byTab.keys().next().value
      if (oldest === undefined) break
      this.byTab.delete(oldest)
    }
    return entry
  }

  drop(tabId: string): void {
    this.byTab.delete(tabId)
  }
}
