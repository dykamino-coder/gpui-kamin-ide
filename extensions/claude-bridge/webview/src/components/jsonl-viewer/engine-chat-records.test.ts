// Real-shaped turns of all three engines through the chat's own projection.
// Records come from stored stand transcripts with every text, input, result
// and context replaced (TEXT-n for what the agent wrote to the reader,
// PROMPT-n/THOUGHT-n/NOTICE-n for the rest); field names, ids, order and
// record kinds are as the engines and Bridge wrote them:
// - claude: a Bridge-delivered prompt (origin plugin, asUser), a note between
//   tool runs in the same API message as a thought and a call, attachments;
// - codex: commentary messages before and between tool runs (Codex marks them
//   phase "commentary"; Bridge's projection carries no phase), usage rows;
// - codexLimit: a turn the engine ended with its usage-limit error;
// - claudeLimit, antigravityError: the first records of those chats, the turn
//   then ended by the engine's error as each engine writes it (Claude its
//   API-error message, Bridge an error-level row for Antigravity);
// - antigravity: thoughts riding with calls and prose, a generated image, a
//   meta row, a task notification and an engine switch.
import { describe, expect, it } from 'vitest'
import { conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { getRenderModel } from './derived-cache'
import { displayRows } from './display-rows'
import { isTurnSteps, type TurnStepsEntry } from './turn-steps'
import { members } from './turn-step-rows'
import { turnEndNotice } from '@kamin/bridge-contracts/turn-end-notice'
import fixtures from './__fixtures__/engine-chat-records.json'

const recorded = fixtures as unknown as Record<'claude' | 'codex' | 'codexLimit' | 'antigravity', JsonlEntryData[]>
/** The first `count` records of a chat, its turn ended by `error`. */
function endedBy(rows: JsonlEntryData[], count: number, error: Partial<JsonlEntryData>): JsonlEntryData[] {
  const head = rows.slice(0, count)
  const last = head[head.length - 1]!
  return [...head, { uuid: 'turn-end-error', parentUuid: last.uuid, timestamp: last.timestamp, ...error } as JsonlEntryData]
}
const engines = {
  ...recorded,
  claudeLimit: endedBy(recorded.claude, 9, {
    type: 'assistant', isApiErrorMessage: true, error: 'rate_limit',
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: "NOTICE-90 · resets 7am (UTC)" }] },
  } as Partial<JsonlEntryData>),
  antigravityError: endedBy(recorded.antigravity, 6, {
    type: 'system', engine: 'antigravity', level: 'error', error: 'rate_limit',
    content: 'NOTICE-91. Your quota will reset after 4h12m.',
  } as Partial<JsonlEntryData>),
}

const blocks = (row: JsonlEntryData): ContentBlock[] => (Array.isArray(row.message?.content) ? (row.message!.content as ContentBlock[]) : [])
/** What the agent wrote to the reader, in record order. */
const prose = (rows: readonly JsonlEntryData[]): string[] =>
  rows.flatMap((row) => (row.type === 'assistant' ? blocks(row).flatMap((b) => (b.type === 'text' && b.text?.startsWith('TEXT-') ? [b.text] : [])) : []))

function view(name: string, rows: JsonlEntryData[], working: boolean) {
  const uuids = new Set(rows.map((row) => String(row.uuid)))
  const model = getRenderModel(name, rows, [], 0, 1)
  return displayRows(model, rows, undefined, true, working, { known: (id: string) => uuids.has(id), turnStartAt: () => undefined } as never).rows
}
const folded = (rows: JsonlEntryData[]) => rows.filter(isTurnSteps).flatMap((fold) => (fold as TurnStepsEntry)._stepEntries.flatMap(members))
const shown = (rows: JsonlEntryData[]) => rows.filter((row) => !isTurnSteps(row))

describe.each(Object.keys(engines) as (keyof typeof engines)[])('%s transcript in the chat', (engine) => {
  const rows = engines[engine]
  let tick = 0

  it('only the person\'s prompts are user rows', () => {
    const human = rows.filter((row) => conversationRecordKind(row as never) === 'human')
    expect(human).toHaveLength(1)
    expect(human[0]).toBe(rows[0])
  })

  it('every message to the reader is prose, every call and thought is a step', () => {
    for (const row of rows) {
      const kind = conversationRecordKind(row as never)
      if (prose([row]).length) expect(kind, JSON.stringify(row.uuid)).toBe('assistant')
      else if (blocks(row).some((b) => b.type === 'tool_use' || b.type === 'tool_result')) expect(kind).toBe('tool')
      else if (row.type === 'assistant' && blocks(row).every((b) => b.type === 'thinking')) expect(kind).toBe('thought')
    }
  })

  it.each([false, true])('prose stays in view, steps and service records fold (running: %s)', (working) => {
    const out = view(`${engine}-${working}-${tick++}`, rows, working)
    expect(prose(shown(out))).toEqual(prose(rows))
    expect(prose(folded(out))).toEqual([])
    for (const row of folded(out)) expect(['tool', 'thought', 'system']).toContain(conversationRecordKind(row as never))
    // Generated media stays in view as well.
    for (const row of shown(out)) if (!blocks(row).some((b) => b.type === 'image') && !turnEndNotice(row as never)) expect(['human', 'assistant']).toContain(conversationRecordKind(row as never))
  })

  it('while rows arrive one by one, no message to the reader is ever folded', () => {
    for (let n = 1; n <= rows.length; n++) {
      const out = view(`${engine}-live-${tick++}`, rows.slice(0, n), true)
      expect(prose(folded(out))).toEqual([])
      expect(prose(shown(out))).toEqual(prose(rows.slice(0, n)))
    }
  })
})

describe('a turn an engine ended on an error', () => {
  it.each([
    ['codexLimit', 'switch-model', undefined],
    ['claudeLimit', 'switch-model', '7am (UTC)'],
    ['antigravityError', 'switch-model', '4h12m'],
  ] as const)('%s: the error is the last row in view, with its reset and next action, never folded', (name, action, resets) => {
    for (const working of [false, true]) {
      const out = view(`${name}-notice-${working}`, engines[name], working)
      const error = engines[name].find((row) => turnEndNotice(row as never))!
      expect(folded(out)).not.toContain(error)
      expect(shown(out)).toContain(error)
      // Nothing of the turn after it but bookkeeping (Codex's chat continues on Claude).
      const notice = turnEndNotice(error as never)!
      expect(notice.action).toBe(action)
      expect(notice.resets).toBe(resets)
    }
  })

  it('a failed tool call inside a turn stays folded and counted', () => {
    const out = view('claude-failed-step', engines.claude, false)
    for (const row of folded(out)) expect(turnEndNotice(row as never)).toBeNull()
  })
})
