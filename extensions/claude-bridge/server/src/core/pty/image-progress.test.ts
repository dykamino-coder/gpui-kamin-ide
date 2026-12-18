import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { CodexEventNormalizer } from '../codex/normalize'
import { AntigravityTranscript } from './antigravity-transcript'
import { ImageProgress } from './image-progress'
import { sendToClient } from './session-io'

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))

it('tracks concurrent Codex calls through failure, completion and interruption without streaming bytes', () => {
  const session = { id: 'test' } as PtySession
  const progress = new ImageProgress()
  const events = new CodexEventNormalizer()
  const base = { threadId: 't', turnId: 'turn' }
  function send(method: string, id: string, result?: string) {
    const item = { id, type: 'imageGeneration', result, prompt: 'private' }
    for (const event of events.normalize(method, { ...base, item })) progress.observe(session, event)
  }
  send('item/started', 'a')
  send('item/started', 'b')
  send('item/completed', 'a')
  expect(sendToClient).toHaveBeenCalledTimes(1)
  send(
    'item/completed',
    'b',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  )
  send('item/started', 'c')
  progress.observe(session, { ...base, at: 1, kind: 'turn.completed', status: 'interrupted' })
  const frames = vi.mocked(sendToClient).mock.calls.map(([, frame]) => frame)
  expect(frames).toMatchObject(
    [true, false, true, false].map((__streaming) => ({
      type: 'streaming:entry',
      sessionId: 'test',
      entry: { __imageGeneration: true, __streaming },
    })),
  )
  expect(JSON.stringify(frames)).not.toMatch(/private|iVBOR/)
})

it('Antigravity only signals a pending native generate_image call', () => {
  const root = testDirectorySync(path.join(os.tmpdir(), 'agy-generation-'))
  try {
    const input = path.join(root, 'transcript.jsonl')
    const transcript = new AntigravityTranscript(input, path.join(root, 'out.jsonl'), 'native', vi.fn())
    function step(step_index: number, type: string, name?: string) {
      const tool_calls = name ? [{ name, args: {} }] : []
      fs.appendFileSync(input, JSON.stringify({ step_index, type, tool_calls, source: 'MODEL', status: 'DONE' }) + '\n')
      transcript.drain()
      return transcript.generatingImage
    }
    expect(step(0, 'PLANNER_RESPONSE', 'mcp_bridge_generate_image')).toBe(false)
    expect(step(1, 'MCP_TOOL')).toBe(false)
    expect(step(2, 'PLANNER_RESPONSE', 'generate_image')).toBe(true)
    expect(step(3, 'GENERATE_IMAGE')).toBe(false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
