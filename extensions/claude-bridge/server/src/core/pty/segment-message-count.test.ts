import { expect, it } from 'vitest'
import { buildSegmentIndex } from './segment-index'
import { SegmentIndexBuilder } from './segment-index-builder'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

for (const engine of ['claude', 'codex', 'antigravity']) {
  it(`${engine}: shares the folding definition for queued prompts and service envelopes`, () => {
    const entries = [
      { type: 'attachment', uuid: 'queued-human', attachment: { type: 'queued_command', prompt: 'Please continue' } },
      { type: 'user', uuid: 'command-error', message: { content: 'Unknown command: inspect' } },
      { type: 'user', uuid: 'hook', isMeta: true, message: { content: 'Hook completed' } },
      {
        type: 'user',
        uuid: 'peer',
        message: { content: '<teammate-message teammate_id="worker">Report</teammate-message>' },
      },
      { type: 'assistant', uuid: 'reply', message: { content: [{ type: 'text', text: 'Done' }] } },
    ] as JsonlEntry[]
    expect(buildSegmentIndex(entries.slice(0, 1), []).counts).toEqual([1])
    expect(buildSegmentIndex(entries.slice(1, 4), []).counts).toEqual([0])
    expect(buildSegmentIndex(entries, []).counts).toEqual([2])
    const builder = new SegmentIndexBuilder()
    entries.forEach((entry) => builder.add(entry))
    expect(builder.build().counts).toEqual([2])
  })

  it(`${engine}: counts a prompt and answer, excluding sixty calls and service records`, () => {
    const row = (type: string, content: unknown, id?: string): JsonlEntry =>
      ({
        type,
        uuid: `${type}-${id}`,
        message: { role: type, content, ...(id ? { id } : {}) },
      }) as JsonlEntry
    const calls = Array.from({ length: 60 }, (_, i) =>
      row('assistant', [{ type: 'tool_use', id: `tool-${i}`, name: 'Read', input: {} }], `call-${i}`),
    )
    const entries = [
      row('user', 'Please inspect'),
      ...calls,
      row('assistant', [{ type: 'thinking', thinking: 'reasoning' }], 'reasoning'),
      row('user', 'MCP task 12345678-1234-1234-1234-123456789abc (user-tools/PowerShell) completed.'),
      row('user', '<task-notification><task-id>x</task-id><status>completed</status></task-notification>'),
      row('assistant', [{ type: 'text', text: 'The answer' }], 'answer'),
      row('assistant', [{ type: 'text', text: 'More of the same answer' }], 'answer'),
    ]
    expect(buildSegmentIndex(entries, []).counts).toEqual([2])
    const builder = new SegmentIndexBuilder()
    for (const entry of entries) builder.add(entry)
    expect(builder.build().counts).toEqual([2])
    const clone = builder.clone()
    clone.add(entries.at(-1)!)
    expect(clone.build().counts).toEqual([2])
  })
}
