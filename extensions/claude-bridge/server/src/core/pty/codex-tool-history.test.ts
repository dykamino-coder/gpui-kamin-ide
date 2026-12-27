import { expect, it } from 'vitest'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { codexItems } from './codex-continuation'

it.each(['bridge_more', 'bridge'])('replays skills from %s with its original call id and result', (server) => {
  const row = (offset: number, role: 'assistant' | 'user', block: ContentBlock) => ({
    offset,
    end: offset + 1,
    entry: { type: role, uuid: String(offset), parentUuid: null, message: { role, content: [block] } } as JsonlEntry,
  })
  const name = `mcp__${server}__ListWorkspaceSkills`
  const rows = [
    row(0, 'assistant', { type: 'tool_use', id: 'skills', name, input: {} }),
    row(1, 'user', { type: 'tool_result', tool_use_id: 'skills', content: 'catalog' }),
  ]
  expect(codexItems(rows)).toEqual([
    {
      type: 'function_call',
      namespace: 'mcp__bridge',
      name: 'ListWorkspaceSkills',
      arguments: '{}',
      call_id: 'skills',
    },
    { type: 'function_call_output', call_id: 'skills', output: 'catalog' },
  ])
})
