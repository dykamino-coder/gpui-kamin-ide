import { expect, it } from 'vitest'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { promptRow } from './transcript-prompts'

it.each([{ agentId: 'a' }, { subagentId: 'b' }, { isMeta: true }, { isSidechain: true }])(
  'ignores child and hidden queued prompts %o',
  (flags) => {
    const row = { ...flags, uuid: 'other', type: 'attachment', attachment: { type: 'queued_command', prompt: 'hello' } }
    expect(promptRow(row as JsonlEntry)).toBeUndefined()
  },
)
