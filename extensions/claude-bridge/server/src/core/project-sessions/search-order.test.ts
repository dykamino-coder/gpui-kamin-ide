import fsp from 'node:fs/promises'
import { expect, it } from 'vitest'
import { addConversation, at, ctxFor, makeLayout, user } from './fixtures.test-support'
import { searchSessions } from './search'

it('matches escaped JSON and text spanning blocks just like the rendered conversation', async () => {
  const layout = makeLayout()
  try {
    const ctx = ctxFor(layout, 'aaaaaaaa-0000-4000-8000-000000000001', '/project')
    addConversation(layout, ctx.tokenId, ctx.cwd, 'escaped', [
      JSON.stringify(user('needle', at(1))).replace('needle', 'n\\u0065edle'),
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'first' },
            { type: 'text', text: 'second' },
          ],
        },
      },
      user('ΜΕΣΑ', at(2)),
      JSON.stringify(user('Профиль роли', at(3))).replace('П', '\\u041f'),
      user('ЁЛОЧКА', at(4)),
      { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: {} } },
      user('Профиль пользователя', at(5)),
      user('Настройки роли', at(6)),
      JSON.stringify(user('Профиль редактора', at(7))).replace('редактора', '\\u0440едактора'),
    ])
    for (const query of [
      'NEEDLE',
      'first\nsecond',
      'μες',
      'профиль роли',
      'ёлочка',
      'профиль редактора',
      'trigger=[object Object]',
    ]) {
      expect((await searchSessions(ctx, { query })).entries, query).toBe(1)
    }
  } finally {
    await fsp.rm(layout.root, { recursive: true, force: true })
  }
})

it('orders a previously undated transcript by its first timestamp after append', async () => {
  const layout = makeLayout()
  try {
    const token = 'aaaaaaaa-0000-4000-8000-000000000001'
    const cwd = '/project'
    const ctx = ctxFor(layout, token, cwd)
    addConversation(layout, token, cwd, 'older', [user('needle one', at(1))])
    const { file } = addConversation(layout, token, cwd, 'newer', [{ type: 'system' }])
    const search = async () => (await searchSessions(ctx, { query: 'needle' })).blocks[0]
    expect(await search()).toMatch(/^older /)
    await fsp.appendFile(file, JSON.stringify(user('needle two', at(2))) + '\n')
    expect(await search()).toMatch(/^newer /)
  } finally {
    await fsp.rm(layout.root, { recursive: true, force: true })
  }
})
