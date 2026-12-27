import { expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import { nameFileCaller } from './file-caller'
import { claudeFileCaller, noteToolContext } from './claude-call-context'
import { antigravityFileCaller, observeFileCaller } from '../hooks/antigravity-file-caller'
import { mcpCallFrame } from './mcp-progress'

const session = { id: 'chat' } as PtySession
const args = { file_path: 'note' }

it('binds the caller to the actual invocation, outside model arguments, also on retry', () => {
  const input = { ...args, fileOwner: 'forged' }
  const frame = () => mcpCallFrame('call', { toolName: 'Read', input })
  expect(frame().fileOwner).toBeUndefined()
  nameFileCaller(session, input, 'thread')
  const first = frame().fileOwner
  expect(first).toBeTruthy()
  expect(first).not.toBe('forged')
  expect(frame().fileOwner).toBe(first)
  nameFileCaller(session, input, 'child')
  expect(frame().fileOwner).not.toBe(first)
})

it('separates the main Claude stream and child and refuses to guess without a stream', () => {
  const owner = (id: string) => claudeFileCaller(session, { _meta: { 'claudecode/toolUseId': id } })
  noteToolContext(session, 'first', new Set())
  noteToolContext(session, 'second', new Set(), 'worker')
  expect(owner('first')).toBe('main')
  expect(owner('second')).toBe('child:worker')
  expect(owner('unknown')).toBeUndefined()
})

it('does not assign overlapping identical calls to an arbitrary conversation', () => {
  const call = (id: string) => ({ conversationId: id, toolCall: { id, name: 'mcp_bridge_Read', args } })
  const owner = () => antigravityFileCaller(session, undefined, 'Read', args)
  observeFileCaller(session, call('one'), true)
  observeFileCaller(session, call('two'), true)
  expect(owner()).toBeUndefined()
  observeFileCaller(session, call('one'), false)
  expect(owner()).toBe('two')
  expect(owner()).toBeUndefined()
})
