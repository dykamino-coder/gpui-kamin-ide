import { describe, expect, it } from 'vitest'
import { CodexEventNormalizer } from './normalize'
import { CodexTranscriptProjector } from './transcript'

const result = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const base = { threadId: 'thread', turnId: 'turn' }
const image = { id: 'ig_123', status: 'completed', result }
const raw = { ...base, item: { ...image, type: 'image_generation_call' } }
const typed = { ...base, item: { ...image, type: 'imageGeneration' } }

describe('Codex generated pictures', () => {
  it.each([true, false])('projects one picture for both completion formats, raw first = %s', (rawFirst) => {
    const events = new CodexEventNormalizer(() => 123)
    const chat = new CodexTranscriptProjector('/work')
    chat.project({
      kind: 'session.started',
      engine: 'codex',
      threadId: 'thread',
      model: 'gpt-6.3-astra',
      resumed: false,
      at: 0,
    })
    expect(events.normalize('item/started', typed)).toEqual([{ ...base, at: 123, kind: 'image.started', id: image.id }])
    const frames = [
      ['rawResponseItem/completed', raw],
      ['item/completed', typed],
    ] as const
    const rows = [...frames]
    if (!rawFirst) rows.reverse()
    const projected = rows
      .flatMap(([method, frame]) => events.normalize(method, frame))
      .flatMap((event) => chat.project(event))
    expect(projected).toHaveLength(1)
    expect(projected[0]).toMatchObject({
      type: 'assistant',
      uuid: image.id,
      engine: 'codex',
      message: {
        model: 'gpt-6.3-astra',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: result } }],
      },
    })
    expect(events.normalize('item/completed', { ...typed, turnId: 'other' })).toHaveLength(1)
  })

  it('ignores unrelated raw messages and never opens remote or local references', () => {
    const events = new CodexEventNormalizer()
    expect(events.normalize('rawResponseItem/completed', { ...base, item: { type: 'message' } })).toEqual([])
    for (const [i, fields] of [
      { result: 'https://example.invalid/image.png' },
      { result: '/etc/passwd' },
      { result: undefined, fileId: 'private', savedPath: '/tmp/image.png' },
      { result: 'iVBORw0KGgo=!!' },
      { status: 'failed' },
    ].entries()) {
      const item = { ...typed.item, ...fields, id: 'bad-' + i }
      const output = events.normalize('item/completed', { ...base, item })
      expect(output).toMatchObject([{ kind: 'notice', level: 'warning' }])
      expect(JSON.stringify(output)).not.toMatch(/private|example|passwd|image\.png|iVBOR/)
    }
  })
})
