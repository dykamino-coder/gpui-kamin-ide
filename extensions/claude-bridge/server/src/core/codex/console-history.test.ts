import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { recentConsoleMessages } from './console-history'

it('restores only visible messages in this thread, in saved order, from a bounded tail', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codex-console-'))
  const file = path.join(dir, 'session.jsonl')
  const row = (role: string, content: unknown, overrides = {}) =>
    JSON.stringify({
      engine: 'codex',
      type: role,
      uuid: 'id',
      sessionId: 'thread',
      timestamp: '2026-01-01T12:00:00Z',
      message: { role, content },
      ...overrides,
    })
  try {
    await writeFile(
      file,
      [
        row('user', 'oldest'),
        row('user', 'x'.repeat(140_000)),
        row('user', 'foreign', { sessionId: 'another' }),
        row('user', 'side', { isSidechain: true }),
        row('user', 'metadata', { isMeta: true }),
        row('assistant', [
          { type: 'thinking', thinking: 'opaque' },
          { type: 'tool_use', name: 'internal' },
        ]),
        row('user', 'first visible'),
        '{torn line',
        row('assistant', [{ type: 'text', text: 'second visible' }]),
      ].join('\n'),
    )
    const result = await recentConsoleMessages(file, 'thread')
    expect(result).toMatch(/first visible[\s\S]+second visible/)
    expect(result).not.toMatch(/oldest|foreign|metadata|opaque|internal|side|x{20}/)
    expect(await recentConsoleMessages(file, 'unavailable')).toBe('')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('renders transferred turns from earlier engines and switch notices from a unified log', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codex-console-multi-'))
  const file = path.join(dir, 'unified.jsonl')
  try {
    await writeFile(
      file,
      [
        JSON.stringify({
          type: 'user',
          engine: 'antigravity',
          uuid: 'a-u1',
          sessionId: 'agy-1',
          timestamp: '2026-12-06T10:00:00Z',
          message: { role: 'user', content: 'Read README please' },
        }),
        JSON.stringify({
          type: 'assistant',
          engine: 'antigravity',
          uuid: 'a-a1',
          sessionId: 'agy-1',
          timestamp: '2026-12-06T10:00:01Z',
          message: { role: 'assistant', model: 'gemini-4-neon-high', content: [{ type: 'text', text: 'Read it.' }] },
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'engine_switch',
          uuid: 'sw-1',
          fromEngine: 'antigravity',
          fromModel: 'gemini-4-neon-high',
          engine: 'codex',
          model: 'gpt-5.4',
          timestamp: '2026-12-06T10:00:02Z',
          content: '→ gpt-5.4',
        }),
      ].join('\n') + '\n',
    )
    const result = await recentConsoleMessages(file, null)
    expect(result).toContain('Read README please')
    expect(result).toContain('Read it.')
    expect(result).toContain('Antigravity (gemini-4-neon-high) → ChatGPT (gpt-5.4)')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('labels each earlier reply with the agent that wrote it, not the agent the chat runs now', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codex-console-authors-'))
  const file = path.join(dir, 'unified.jsonl')
  const reply = (engine: string | undefined, text: string, second: number) =>
    JSON.stringify({
      type: 'assistant',
      ...(engine ? { engine } : {}),
      uuid: `r${second}`,
      sessionId: engine === 'codex' ? 'thread' : 'claude-1',
      timestamp: `2026-12-18T11:27:${String(second).padStart(2, '0')}Z`,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    })
  try {
    await writeFile(
      file,
      [
        reply(undefined, "You've hit your weekly limit", 1),
        reply('antigravity', 'agy answer', 2),
        reply('codex', 'codex answer', 3),
      ].join('\n') + '\n',
    )
    const plain = (await recentConsoleMessages(file, null)).replace(/\x1b\[[0-9;]*m/g, '')
    expect(plain).toMatch(/● Claude {2}\d\d:\d\d:\d\d\r\n {2}You've hit your weekly limit/)
    expect(plain).toMatch(/● Antigravity {2}\d\d:\d\d:\d\d\r\n {2}agy answer/)
    expect(plain).toMatch(/● ChatGPT {2}\d\d:\d\d:\d\d\r\n {2}codex answer/)
    expect(plain.match(/● ChatGPT/g)).toHaveLength(1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
