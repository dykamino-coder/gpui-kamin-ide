import { expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { SegmentIndexBuilder } from './segment-index-builder'
import { AgentHistoryIndex } from '@kamin/bridge-client/session/agent-history-index'
import { ChildAgentIndex } from './child-agent-index'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

function add(index: SegmentIndexBuilder, type: string, content: unknown, extra = {}) {
  index.add({ type, message: { content }, ...extra } as JsonlEntry, 42)
}

function spawn(index: SegmentIndexBuilder, id: string) {
  add(index, 'assistant', [
    { type: 'tool_use', id, name: 'Agent', input: { description: 'reader', prompt: 'private' } },
  ])
}

it('keeps Claude team lifecycle in order across pages without storing messages', () => {
  const index = new SegmentIndexBuilder()
  const tool = (name: string, id: string, input: object) =>
    add(index, 'assistant', [{ type: 'tool_use', name, id, input }])
  tool('Agent', 'a', { name: 'reader', team_name: 'team' })
  add(index, 'user', [{ type: 'tool_result', tool_use_id: 'a' }], {
    toolUseResult: { status: 'teammate_spawned', agentId: 'file' },
  })
  const idle =
    '<teammate-message teammate_id="reader">{"type":"idle_notification","summary":"private"}</teammate-message>'
  add(index, 'user', idle)
  const copy = index.clone()
  tool('SendMessage', 'b', { recipient: 'reader', content: 'private' })
  add(index, 'user', [{ type: 'tool_result', tool_use_id: 'b', content: 'private' }])
  add(index, 'user', [{ type: 'text', text: idle }])
  tool('TeamDelete', 'c', { team_name: 'team' })
  const rows = index.build().agentRows
  expect(rows).toHaveLength(7)
  expect(JSON.stringify(rows)).not.toContain('private')
  expect(JSON.stringify(rows?.[2])).toContain('idle_notification')
  expect(JSON.stringify(rows?.[3])).toContain('SendMessage')
  expect(copy.build().agentRows).toHaveLength(3)
})

it('keeps the name assigned by Claude when a requested teammate name was taken', () => {
  const index = new SegmentIndexBuilder()
  spawn(index, 'a')
  add(index, 'user', [
    {
      type: 'tool_result',
      tool_use_id: 'a',
      content: 'Spawned successfully\nname: reader-2\nagent_id: file2\nprivate',
    },
  ])
  const receipt = JSON.stringify(index.build().agentRows?.at(-1))
  expect(receipt).toContain('reader-2')
  expect(receipt).toContain('file2')
  expect(receipt).not.toContain('private')
})

it('bounds teammate events and ignores free text and unrelated notices', () => {
  const index = new SegmentIndexBuilder()
  spawn(index, 'a')
  const notify = (text: string) =>
    add(index, 'user', '<teammate-message teammate_id="reader">' + text + '</teammate-message>')
  notify('private')
  notify('{"type":"other"}')
  expect(index.build().agentRows).toHaveLength(1)
  for (let i = 0; i < 500; i++) notify('{"type":"idle_notification"}')
  expect(index.build().agentRows).toHaveLength(257)
})

it('indexes child lifecycles beyond the last page without retaining text or binary outputs', () => {
  const index = new SegmentIndexBuilder()
  spawn(index, 'a')
  add(index, 'user', [{ type: 'tool_result', tool_use_id: 'a', asyncAgentId: 'child', content: 'private' }])
  for (let i = 0; i < 600; i++) add(index, 'user', 'ordinary text')
  const copy = index.clone()
  add(copy, 'system', 'private', { subtype: 'task_notification', task_id: 'child', status: 'completed' })
  const rows = copy.build().agentRows
  expect(rows).toHaveLength(3)
  expect(JSON.stringify(rows)).not.toMatch(/private|ordinary/)
  expect(index.build().agentRows).toHaveLength(2)
  expect(copy.build().agentRows).toBeUndefined()
})

it('preserves Claude transcript ids and error signals, drops unrelated results', () => {
  const index = new SegmentIndexBuilder()
  spawn(index, 'first')
  spawn(index, 'second')
  add(index, 'user', [
    { type: 'tool_result', tool_use_id: 'other', content: 'private' },
    { type: 'tool_result', tool_use_id: 'first', content: [{ type: 'text', text: 'private agentId: file13' }] },
    { type: 'tool_result', tool_use_id: 'second', is_error: true, content: 'private' },
  ])
  const rows = index.build().agentRows
  expect(rows).toHaveLength(4)
  expect(JSON.stringify(rows)).toContain('file13')
  expect(JSON.stringify(rows)).not.toMatch(/private|other/)
  expect(rows?.at(-1)).toMatchObject({ message: { content: [{ is_error: true }] } })
})

it('does not turn quoted examples into an active child during replay', () => {
  const index = new SegmentIndexBuilder()
  spawn(index, 'reader')
  add(index, 'user', [
    {
      type: 'tool_result',
      tool_use_id: 'reader',
      content:
        'Report with name: wrong\nagent_id: wrong\nExample Async agent launched\nagentId: example\nagentId: real-file',
    },
  ])
  const receipt = index.build().agentRows?.at(-1)
  expect(receipt).toMatchObject({ toolUseResult: { agentId: 'real-file' } })
  expect(JSON.stringify(receipt)).not.toContain('asyncAgentId')
})

it('bounds retained spawns and emits a snapshot again on resumed indexing', () => {
  const index = new SegmentIndexBuilder()
  for (let i = 0; i < 500; i++) spawn(index, 'spawn-' + i)
  const rows = index.build().agentRows
  expect(rows).toHaveLength(128)
  expect(index.clone().build().agentRows).toEqual(rows)
  expect(new SegmentIndexBuilder().build()).not.toHaveProperty('agentRows')
})

// INC-2026-0184: a teammate's journal never records an end when an engine switch
// retires its process, so the switch marker is the end of the left engine's agents.
it('ends the agents of the engine a switch left, and only those', () => {
  const index = new AgentHistoryIndex()
  const entry = (row: object) => index.add(row as JsonlEntry)
  const spawn = (id: string, engine?: string) => {
    entry({
      type: 'assistant',
      ...(engine && { engine }),
      message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { name: id } }] },
    })
    const text = `Spawned successfully.\nagent_id: a${id}-1\nname: ${id}\nThe agent is now running.`
    entry({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] },
    })
  }
  spawn('claude1')
  entry({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'done1', name: 'Agent', input: {} }] } })
  entry({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: 'done1', asyncAgentId: 'adone1-1', content: 'Async agent launched' },
      ],
    },
  })
  entry({ type: 'system', subtype: 'task_notification', task_id: 'adone1-1', status: 'completed' })
  entry({
    type: 'system',
    subtype: 'engine_switch',
    fromEngine: 'claude',
    engine: 'codex',
    timestamp: '2026-12-19T10:00:00Z',
  })
  spawn('codex1', 'codex')
  entry({
    type: 'system',
    subtype: 'engine_switch',
    fromEngine: 'codex',
    engine: 'codex',
    timestamp: '2026-12-19T10:01:00Z',
  })
  const links = Object.fromEntries(index.links().map((link) => [link.call, [link.child, link.status, link.endedAt]]))
  expect(links).toEqual({
    claude1: ['aclaude1-1', 'stopped', '2026-12-19T10:00:00Z'],
    done1: ['adone1-1', 'completed', undefined],
    codex1: ['acodex1-1', undefined, undefined],
  })
  const rows = index.snapshot()!
  expect(rows.filter((row) => row.subtype === 'engine_switch')).toEqual([
    {
      type: 'system',
      subtype: 'engine_switch',
      engine: 'codex',
      fromEngine: 'claude',
      timestamp: '2026-12-19T10:00:00Z',
    },
  ])
  expect(rows.find((row) => JSON.stringify(row).includes('"codex1"'))).toMatchObject({ engine: 'codex' })
})
// The frames the Agents view rebuilds from after a switch (the shape the webview's
// useBridgeListeners-engine-switch-agents test feeds): a retired teammate reads stopped.
it('sends a teammate of the engine a switch left as stopped, in the rows and the child records', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'inc-0184-'))
  const journal = {
    type: 'assistant',
    timestamp: new Date(0).toISOString(),
    message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'working' }] },
  }
  writeFileSync(path.join(dir, 'agent-asleeper1-1.jsonl'), JSON.stringify(journal) + '\n')
  const children = new ChildAgentIndex()
  await children.scan([dir])
  const index = new SegmentIndexBuilder(children)
  const text = 'Spawned successfully.\nagent_id: asleeper1-1\nname: sleeper1\nThe agent is now running.'
  add(index, 'assistant', [
    { type: 'tool_use', name: 'Agent', id: 'toolu_sleeper1', input: { name: 'sleeper1', description: 'sleeper1' } },
  ])
  add(index, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_sleeper1', content: [{ type: 'text', text }] }])
  expect(index.build().childAgents?.map((child) => child.state)).toEqual(['running'])
  add(index, 'system', undefined, {
    subtype: 'engine_switch',
    fromEngine: 'claude',
    engine: 'codex',
    timestamp: '2026-12-19T10:00:00Z',
  })
  const { agentRows, childAgents } = index.build()
  expect(agentRows?.at(-1)).toEqual({
    type: 'system',
    subtype: 'engine_switch',
    engine: 'codex',
    fromEngine: 'claude',
    timestamp: '2026-12-19T10:00:00Z',
  })
  expect(agentRows?.[1]).toMatchObject({ toolUseResult: { agentId: 'asleeper1-1' } })
  expect(childAgents).toMatchObject([
    { id: 'asleeper1-1', parent: null, call: 'toolu_sleeper1', state: 'stopped', endedAt: '2026-12-19T10:00:00Z' },
  ])
})
