import { describe, expect, it } from 'vitest'
import { displayRows, isTurnSteps, workedMs, RenderModels, type ChatRow } from '../../chat-view.js'

const models = new RenderModels()
const getRenderModel = models.get.bind(models)

const at = (s: number) => new Date(s * 1000).toISOString()
const text = (uuid: string, s: number, content: string, type = 'assistant'): ChatRow => ({
  type, uuid, timestamp: at(s), message: { role: type, content },
})
const call = (uuid: string, s: number): ChatRow => ({
  type: 'assistant', uuid, timestamp: at(s), message: { role: 'assistant',
    content: [{ type: 'tool_use', id: uuid, name: 'Read', input: {} }] },
})
const result = (id: string, s: number): ChatRow => ({
  type: 'user', uuid: `${id}-result`, timestamp: at(s), message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
})
let version = 0
function times(rows: ChatRow[], working = false) {
  const model = getRenderModel(`idle-${++version}`, rows, [], 0, 1)
  return displayRows(model, rows, undefined, working, {})
    .rows.filter(isTurnSteps).map(row => ({ running: row._turnSteps.running, ms: workedMs(row._turnSteps, 4_000_000) }))
}
const before = () => [text('prompt', 0, 'Work', 'user'), call('first', 1), result('first', 7), text('progress', 8, 'First stage complete')]
const resumed = () => [call('second', 3600), result('second', 3605), text('answer', 3610, 'Done')]

describe('recorded interruptions do not count as work', () => {
  it.each(['claude', 'codex', 'antigravity'])('%s: partitions work around a server restart, ignoring the late restart timestamp', engine => {
    const stop: ChatRow = { type: 'system', uuid: 'stop', timestamp: at(3500),
      subtype: 'turn_interrupted', content: 'Response interrupted by server restart' }
    const blocks = times([...before(), stop, ...resumed()].map(row => ({ ...row, engine })))
    expect(blocks.map(b => b.ms)).toEqual([6000, 11000])
    expect(blocks.reduce((sum, b) => sum + b.ms!, 0)).toBe((8 - 1 + 3610 - 3600) * 1000)
  })

  it('retains a hidden CLI interrupt marker for timing without treating the prompt badge as a stop', () => {
    expect(times([...before(), text('stop', 12, '[Request interrupted by user]', 'user'), ...resumed()])
      .reduce((sum, b) => sum + b.ms!, 0)).toBe(17000)
  })

  it('freezes a stopped block even while the connection still reports working', () => {
    expect(times([...before().slice(0, -1), { type: 'system', uuid: 'stop', timestamp: at(3500),
      subtype: 'turn_interrupted', content: 'Response interrupted by server restart' }], true))
      .toEqual([{ running: false, ms: 6000 }])
  })

  it.each(['isAbortedMidStream', 'interruptedByUser'] as const)('recognizes assistant %s without inferring pauses from long tools', flag => {
    const interrupted = { ...text('progress', 8, 'Stopped'), [flag]: true }
    expect(times([...before().slice(0, -1), interrupted, ...resumed()]).reduce((sum, b) => sum + b.ms!, 0)).toBe(17000)
    expect(times([...before(), ...resumed()]).reduce((sum, b) => sum + b.ms!, 0)).toBe(3_609_000)
  })

  it('does not stop primary work on a sidechain interruption', () => {
    expect(times([...before(), { ...text('other', 10, 'Stopped'), isAbortedMidStream: true, isSidechain: true }, ...resumed()])
      .reduce((sum, b) => sum + b.ms!, 0)).toBe(3_609_000)
  })

  it('leaves out a wait whose answer a service record keeps apart from its call', () => {
    // Claude Code 2.1.354 writes the decision of the permission hook between them.
    const decision = { type: 'attachment', uuid: 'decision', timestamp: at(2), attachment: { type: 'hook_permission_decision' } } as unknown as ChatRow
    const permission = { ...result('first', 306), mcpMeta: { _meta: { 'bridge/userWaitMs': 304_000 } } }
    expect(times([text('prompt', 0, 'Work', 'user'), call('first', 1), decision, permission, text('answer', 308, 'Done')]).map(b => b.ms)).toEqual([3000])
  })

  it('goes on after a question whose answer is kept apart from it', () => {
    const ask = call('ask', 1)
    ask.message!.content = [{ type: 'tool_use', id: 'ask', name: 'AskUserQuestion', input: {} }]
    const note = { type: 'attachment', uuid: 'note', timestamp: at(2), attachment: { type: 'hook_permission_decision' } } as unknown as ChatRow
    const rows = [text('prompt', 0, 'Work', 'user'), ask, note, result('ask', 3001), call('next', 3002)]
    expect(times(rows, true).at(-1)).toEqual({ running: true, ms: 999_000 })
  })

  it('subtracts overlapping permission waits and stopped time only once', () => {
    const permission = { ...result('first', 7), mcpMeta: { _meta: { 'bridge/userWaitMs': 6000 } } }
    const stop: ChatRow = { type: 'system', uuid: 'stop', interruptedByUser: true,
      timestamp: at(6), content: 'Stopped' }
    expect(times([text('prompt', 0, 'Work', 'user'), call('first', 1), stop, permission, ...resumed()])
      .reduce((sum, b) => sum + b.ms!, 0)).toBe((3610 - 3600) * 1000)
  })
})

it.each(['claude', 'codex', 'antigravity'])('%s keeps the partial answer visible after Stop and replay', engine => {
  const stop: ChatRow = engine === 'claude'
    ? text('stop', 2, '[Request interrupted by user]', 'user')
    : { type: 'system', uuid: 'stop', timestamp: at(2), content: 'Interrupted by user', interruptedByUser: true }
  const rows = [text('prompt', 0, 'Go', 'user'), text('reply', 1, 'Part of the reply'), stop]
  const live = new RenderModels()
  live.get(engine, [rows[0]!, { ...rows[1]!, __streaming: true }], [], 0, 1)
  for (const view of [live, new RenderModels()]) {
    const model = view.get(engine, rows, [], 0, 2)
    const shown = displayRows(model, rows, undefined, false, {}).rows
    expect(shown.filter(row => row.uuid === 'reply').map(row => row.message?.content)).toEqual(['Part of the reply'])
  }
})
