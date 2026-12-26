import fsp from 'node:fs/promises'
import { expect, it } from 'vitest'
import { addConversation, ctxFor, makeLayout } from './fixtures.test-support'
import { outlineSession } from './outline'
import { oneLine } from './render'

it('preserves normalized preview text across whitespace and slice boundaries', () => {
  for (const text of ['a b c', '  a\tb\n c', 'a' + ' '.repeat(3000) + 'b', 'α\u00a0β', 'x '.repeat(6000), 'a  ']) {
    const expected = text.replace(/\s+/g, ' ').trim()
    for (const max of [1, 2, 3, 4, 120, 300]) {
      expect(oneLine(text, max)).toBe(expected.length > max ? expected.slice(0, max) + '…' : expected)
    }
  }
})

it('counts each Codex usage UUID once across reconnects', async () => {
  const l = makeLayout()
  try {
    const ctx = ctxFor(l, 'aaaaaaaa-0000-4000-8000-000000000001', '/project')
    addConversation(
      l,
      ctx.tokenId,
      ctx.cwd,
      'resume',
      ['a', 'b', 'a'].map((uuid) => ({
        type: 'system',
        engine: 'codex',
        subtype: 'api_usage',
        uuid,
        usage: { input_tokens: 118, output_tokens: 9 },
      })),
    )
    const result = await outlineSession(ctx, { session_id: 'resume' })
    expect(JSON.parse(result.blocks[0]!).usage).toMatchObject({ assistant_messages: 2, input: 236, output: 18 })
  } finally {
    await fsp.rm(l.root, { recursive: true, force: true })
  }
})

it('counts unusual row names and tolerates missing assistant payloads', async () => {
  const l = makeLayout()
  try {
    const ctx = ctxFor(l, 'aaaaaaaa-0000-4000-8000-000000000001', '/project')
    addConversation(l, ctx.tokenId, ctx.cwd, 'broken', [
      { type: 'assistant' },
      { type: 'constructor' },
      { type: '__proto__' },
    ])
    const result = await outlineSession(ctx, { session_id: 'broken' })
    const { types } = JSON.parse(result.blocks[0]!)
    expect(types.constructor).toBe(1)
    expect(types['__proto__']).toBe(1)
  } finally {
    await fsp.rm(l.root, { recursive: true, force: true })
  }
})
