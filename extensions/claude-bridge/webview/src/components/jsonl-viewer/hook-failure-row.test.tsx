import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { SystemEntry } from './SystemEntry'
import { foldTurnSteps, isTurnSteps } from '@kamin/bridge-client/chat-view'

// Live on 6.3.274: the notice that names a broken hook lay inside "13 system
// events" of the folded steps, so the stopped tool just looked broken.
const at = (s: number): string => new Date(Date.UTC(2026, 11, 24, 5, 0, s)).toISOString()
const notice: JsonlEntryData = {
  type: 'system', level: 'warning', uuid: 'hook', timestamp: at(3),
  content: 'Hook PostToolUse (plugin check) "check.cjs" failed with exit code 1: the tool ran.',
}
const rows: JsonlEntryData[] = [
  { type: 'user', uuid: 'p', timestamp: at(0), message: { role: 'user', content: 'do it' } },
  { type: 'assistant', uuid: 'call', parentUuid: 'p', timestamp: at(1),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } },
  notice,
  { type: 'system', uuid: 'plain', timestamp: at(4), content: 'A service line' },
  { type: 'assistant', uuid: 'a', parentUuid: 'call', timestamp: at(5), message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } },
]

it('keeps a broken hook in view and folds plain service lines', () => {
  const shown = foldTurnSteps(rows, { working: false }).rows
  expect(shown.map((row) => row.uuid)).toContain('hook')
  const folded = shown.filter(isTurnSteps).flatMap((row) => row._stepEntries.map((step) => step.uuid))
  expect(folded).not.toContain('hook')
  expect(folded).toContain('plain')
})

it('marks it as a warning', () => {
  // The suite has no DOM: the vnode tree itself says what is drawn.
  const drawn = JSON.stringify(SystemEntry({ entry: notice }))
  expect(drawn).toContain('"aria-label":"Warning"')
  expect(drawn).toContain('The check plugin’s post-tool hook failed.')
  expect(drawn).toContain('failed with exit code 1')
  expect(drawn).not.toContain('entry-role')
})