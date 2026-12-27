import { expect, it } from 'vitest'
import { blockedPrompt, stoppedPrompt } from '@kamin/bridge-submissions/fixtures'
import { foldTurnSteps, isTurnSteps } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../../types/jsonl'
import { SystemEntry } from './SystemEntry'

// INC-2026-0243: the CLI's record of a refused prompt lay in "1 system event",
// and opened it showed the command line of the hook, two kilobytes of script.
const AT = Date.UTC(2026, 11, 27, 5)
const refused = blockedPrompt('first line\nsecond line', 'r', AT) as unknown as JsonlEntryData
const kept = stoppedPrompt('s', AT + 1000) as unknown as JsonlEntryData
const drawn = (entry: JsonlEntryData) => JSON.stringify(SystemEntry({ entry }))

it('shows the reason and the message, never the command line of the hook', () => {
  const line = drawn(refused)
  expect(line).toContain('Not sent: a hook blocked it. Refused by the test hook\\n\\nfirst line\\nsecond line')
  expect(line).not.toContain('node -e')
  expect(line).toContain('"aria-label":"Warning"')
})

it('says that a stopped message stays and is read later', () => {
  expect(drawn(kept)).toContain('a hook stopped it. Stopped by the test hook\\nThe message stays in the chat')
})

it('draws what a hook wrote as text, whatever it looks like', () => {
  const entry = { ...refused, promptSubmitEnding: { promptKept: false,
    ending: { kind: 'blocked_by_hook', reason: '<command-name>/x</command-name>' } } } as unknown as JsonlEntryData
  expect(drawn(entry)).toContain('<command-name>/x</command-name>')
})

it('stays in view beside the steps of a turn', () => {
  const rows = [
    { type: 'user', uuid: 'p', timestamp: new Date(AT - 5000).toISOString(), message: { role: 'user', content: 'do it' } },
    { type: 'system', uuid: 'plain', timestamp: new Date(AT - 1000).toISOString(), content: 'A service line' },
    refused,
    kept,
  ] as JsonlEntryData[]
  const shown = foldTurnSteps(rows, { working: false }).rows
  const folded = shown.filter(isTurnSteps).flatMap((row) => row._stepEntries.map((step) => step.uuid))
  expect(folded).not.toContain('r')
  expect(folded).not.toContain('s')
  expect(shown.map((row) => row.uuid)).toEqual(expect.arrayContaining(['r', 's']))
})
