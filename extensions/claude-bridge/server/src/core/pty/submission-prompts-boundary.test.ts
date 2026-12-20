import { expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { mainPromptText } from '@kamin/bridge-submissions'

it.each([{ agentId: 'a' }, { subagentId: 'b' }, { isMeta: true }, { isSidechain: true }])(
  'ignores child and hidden queued prompts %o',
  (flags) => {
    const row = { ...flags, uuid: 'other', type: 'attachment', attachment: { type: 'queued_command', prompt: 'hello' } }
    expect(mainPromptText(row as JsonlEntry)).toBeUndefined()
  },
)
