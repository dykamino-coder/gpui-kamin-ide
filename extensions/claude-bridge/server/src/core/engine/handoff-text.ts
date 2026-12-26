// The handoff text built from a digest: the frame, the history within its
// budget and the note about what is left out.
import { CONTEXT_TAG } from './context-block'
import { engineDisplayName } from './engines'
import type { Handoff, HandoffSource } from './handoff-source'
import { bytes, label, renderTurns, tailBytes } from './handoff-turn'
import { historyNote, noteBound, when, type LeftOut } from './history-note'
import type { TurnDigest } from './turn-digest'

/** Share of an over-budget history kept for the newest turns, verbatim. */
const RECENT_SHARE = 0.8

function requestList(d: TurnDigest, start: number, maxBytes: number): string {
  const before = d.kept.filter((t) => t.index >= start && t.role === 'user').length
  const userCount = d.users - before
  const out: string[] = []
  let used = 0
  for (const { index, line } of d.requests) {
    if (index >= start || out.length === userCount) break
    // Room for the "… N more" line stays.
    const cost = bytes(line) + 1
    if (used + cost > maxBytes - 24) break
    out.push(line)
    used += cost
  }
  if (out.length < userCount) out.push(`- … ${userCount - out.length} more`)
  return `Earlier in the conversation (${start} turns, not included in full) the user asked:\n${out.join('\n')}`
}

function earlierSummary(d: TurnDigest, source: HandoffSource, start: number, maxBytes: number): string {
  const swLines = d.switches.filter((s) => s.index < start).map((s) => s.line)
  const swBlock = swLines.length ? `Earlier engine/model switches:\n${swLines.join('\n')}` : ''
  const swBytes = swBlock ? bytes(swBlock) + 2 : 0
  let room = maxBytes - swBytes
  const fitting = (text: string): string => {
    const size = text ? bytes(text) + 2 : 0
    if (size > room) return ''
    room -= size
    return text
  }
  const hidden = fitting(d.hidden.note(source, start))
  const compaction = fitting(d.compaction && d.compaction.index < start ? d.compaction.text : '')
  const reqBlock = room > 40 ? requestList(d, start, room) : ''
  return [swBlock, compaction, hidden, reqBlock].filter(Boolean).join('\n\n')
}

/** What the joining engine reads before the history. */
function introduction(source: HandoffSource): string[] {
  const names = [...new Set(source.engines ?? [source.engine])].map(engineDisplayName)
  const latest = `${engineDisplayName(source.engine)}${source.model ? ` (${source.model})` : ''}`
  if (source.earlier)
    return [
      `<${CONTEXT_TAG}>`,
      `Bridge note, not written by the user: the earlier part of this conversation, held with`,
      `${names.join(' and ')}, too long to be given in full. Keep its facts, decisions and open tasks.`,
      'Earlier assistant replies carry the engine and model that wrote them; do not attribute them to yourself.',
      'Tool results are abbreviated; re-read files or re-run commands when you need their current content.',
      'The newest turns follow it in full.',
      '<conversation-history>',
    ]
  if (source.delta)
    return [
      `<${CONTEXT_TAG}>`,
      `Bridge note, not written by the user: while you were away, the user continued this conversation with`,
      `${names.join(' and ')}. Engine previously selected: ${latest}. Below is everything since your last`,
      'turn; keep its facts, decisions and open tasks. Earlier assistant replies carry the engine and model',
      'that wrote them; do not attribute them to yourself. Tool results are abbreviated; re-read files or',
      "re-run commands when you need their current content. Then answer the user's message above.",
      '<conversation-history>',
    ]
  return [
    `<${CONTEXT_TAG}>`,
    `Bridge note, not written by the user: you are joining a conversation the user is having with`,
    `${names.join(' and ')}. Engine previously selected: ${latest}. Keep its facts, decisions and open`,
    'tasks, and do not greet the user as if the conversation were new. Earlier assistant replies carry the',
    'engine and model that wrote them; do not attribute them to yourself. Tool results are abbreviated;',
    "re-read files or re-run commands when you need their current content. Then answer the user's message above.",
    '<conversation-history>',
  ]
}

/** The newest turns verbatim, and the user's requests from the ones before them. */
function shortenedHistory(d: TurnDigest, source: HandoffSource, budget: number): { body: string; omitted: LeftOut } {
  const kept = d.kept
  const recentBudget = Math.floor(budget * RECENT_SHARE)
  // The newest turns that fit the share (the newest one always).
  let used = 0
  let i = kept.length
  while (i > 0) {
    const size = kept[i - 1]!.size!
    if (used + size > recentBudget && i < kept.length) break
    used += size
    i--
  }
  let start = i < kept.length ? kept[i]!.index : d.total
  let recent = renderTurns(kept.slice(i))
  // The turn before them did not fit whole (a pasted log, a long answer):
  // its end goes in with the room left — the end of a paste is usually what
  // the conversation went on about.
  const left = recentBudget - bytes(recent) - 2
  if (start > 0 && left > 1_000) {
    const prev = kept[i - 1]!
    const keep = left - 80
    const cut = bytes(prev.text) + (prev.omitted ?? 0) - keep
    const prefix = label(prev.role, prev.author)
    const headLabel = prefix ? `${prefix}: ` : ''
    recent = `${headLabel}[… first ${cut} bytes cut …]${tailBytes(prev.text, keep)}${recent ? `\n\n${recent}` : ''}`
    start--
  }
  // One newest turn can exceed the share alone (a pasted log): keep its end.
  if (bytes(recent) > recentBudget) {
    const cut = bytes(recent) + (kept.at(-1)?.omitted ?? 0) - recentBudget
    recent = `[… ${cut} bytes cut …]${tailBytes(recent, recentBudget)}`
  }
  // The request list gets what the recent turns left (its header and the
  // separator take ~150 bytes); should anything still overflow, its start is cut.
  const room = Math.max(0, budget - bytes(recent) - 150)
  const earlier =
    start > 0 && room > 0
      ? `${earlierSummary(d, source, start, room)}\n\n--- The most recent turns, verbatim ---\n\n`
      : ''
  const first = kept.find((t) => t.index === start) ?? null
  return {
    body: tailBytes(`${earlier}${recent}`, budget),
    omitted: {
      turns: start,
      bytes: Math.max(0, d.fullBytes() - bytes(recent)),
      from: start > 0 ? when(d.tsOf(0)) : null,
      to: start > 0 ? when(d.tsOf(start - 1)) : null,
      line: first?.line ?? null,
      uuid: first?.uuid ?? null,
    },
  }
}

/** The digest with the switch record, added only when the digest has not read
 *  it: wherever it stands in the read entries, and also once budget trims
 *  dropped its turn. */
function withSwitchMarker(digest: TurnDigest, marker: HandoffSource['switchMarker']): TurnDigest {
  if (!marker) return digest
  const { uuid } = marker
  if (uuid && (digest.switches.some((s) => s.uuid === uuid) || digest.kept.some((t) => t.uuid === uuid))) return digest
  const d = digest.clone()
  d.add(marker)
  return d.finish()
}

export function fromDigest(digest: TurnDigest, source: HandoffSource, total: number): Handoff | null {
  const d = withSwitchMarker(digest, source.switchMarker)
  if (d.total === 0) return null
  const { conversationId, target } = source
  const head = introduction(source).join('\n')
  const foot = `</conversation-history>`
  const end = `</${CONTEXT_TAG}>`
  // The history gets the whole budget but the frame and the largest note.
  const frame = bytes(head) + bytes(foot) + bytes(end) + noteBound(conversationId, target) + 4
  const budget = Math.max(1_000, total - frame)
  const shortened = d.fullBytes() > budget
  const { body, omitted } = shortened
    ? shortenedHistory(d, source, budget)
    : { body: renderTurns(d.kept), omitted: null }
  const text = [head, body, foot, historyNote(conversationId, target, omitted, source.delta), end].join('\n')
  return { text, turns: d.total, shortened }
}
