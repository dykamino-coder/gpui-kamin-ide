import { afterEach, describe, expect, it, vi } from 'vitest'
import { anthropicRate, costForUsage } from '@kamin/bridge-contracts/anthropic-pricing'
import { unknownCapacity } from '../engine/native-capacity'
import type { PtySession } from '../types/pty'
import { claudeNativeCapacity } from './claude-models'
import { submitTextToSession } from './session-io'
import { bindSelector, type PickAnswer, type SettingsPick, settingsCommand } from './typed-settings'

// `/model <name>` and `/effort <level>` sent as a message: a pick of this
// chat's selector, never a line for the CLI, which would save the pick as the
// default of every chat of the server.

vi.mock('./antigravity-catalog', () => ({
  loadAntigravityModels: async () => ['low', 'high'].map((l) => ({ id: `gem-pro-${l}`, name: `Gem Pro (${l})` })),
}))
vi.mock('./antigravity-default-model', () => ({
  cachedAntigravityDefaultModel: () => 'gem-pro-high',
  loadAntigravityDefaultModel: async () => 'gem-pro-high',
}))

type Engine = NonNullable<PtySession['engine']>
function chat(engine: Engine, fields: Partial<PtySession> = {}, answer: PickAnswer | null = 'now') {
  const frames: Array<Record<string, unknown>> = []
  const write = vi.fn()
  const session = {
    id: 's1',
    engine,
    state: 'running',
    model: 'claude-opus-5-6',
    effort: 'medium',
    pty: { write, onData: () => ({ dispose: () => {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
    ...fields,
  } as unknown as PtySession
  const picks: SettingsPick[] = []
  if (answer)
    bindSelector(session, (pick, show) => {
      picks.push(pick)
      show(answer)
    })
  const say = async (text: string, id = text) => {
    submitTextToSession(session, text, id)
    return vi.waitFor(() => {
      const last = frames.findLast((frame) => frame.id === id)
      expect(last).toMatchObject({ state: 'read', committed: true })
      return last!.localResponse as string
    })
  }
  return { session, write, picks, say, frames }
}

afterEach(() => vi.restoreAllMocks())

describe('a chat message that sets the model or the effort', () => {
  it.each([
    ['/model haiku', 'claude-haiku-5-5', 'Haiku 5.5'],
    ['  /model claude-sonnet-5-6  ', 'claude-sonnet-5-6', 'Sonnet 5.6'],
    ['/model Sonnet 5.6', 'claude-sonnet-5-6', 'Sonnet 5.6'],
    ['/model sonnet[1m]', 'claude-sonnet-5-6', 'Sonnet 5.6'],
  ])('claude: %j picks %s', async (text, model, name) => {
    const f = chat('claude')
    expect(await f.say(text)).toBe(`Model of this chat: ${name}. Other chats and new chats keep theirs.`)
    expect(f.picks).toEqual([{ type: 'session:change-model', model }])
    expect(f.write).not.toHaveBeenCalled()
  })

  it.each([
    ['/model gem-pro', 'gem-pro-high', 'gem-pro-high'],
    ['/model gem-pro-low', 'gem-pro-low', 'gem-pro-high'],
    ['/model Gem Pro', 'gem-pro-high', 'gem-pro-low'],
    ['/model default', 'gem-pro-high', 'gem-pro-low'],
  ])('antigravity: %j picks %s', async (text, model, current) => {
    const f = chat('antigravity', { model: current === model ? 'other' : current })
    await f.say(text)
    expect(f.picks).toEqual([{ type: 'session:change-model', model }])
    expect(f.write).not.toHaveBeenCalled()
  })

  it.each(['claude', 'antigravity'] as const)('%s: an effort level is a pick too', async (engine) => {
    const f = chat(engine)
    expect(await f.say('/effort HIGH')).toBe(
      'Reasoning effort of this chat: high. Other chats and new chats keep theirs.',
    )
    expect(f.picks).toEqual([{ type: 'session:change-effort', effort: 'high' }])
    expect(f.write).not.toHaveBeenCalled()
  })

  // A model newer than this Bridge must not wait for its next release.
  it.each(['claude-nova-7', 'claude-Nova-7-20270101[1m]', 'opusplan'])(
    'claude: the unlisted %s goes to the CLI as typed, and the chat says so',
    async (model) => {
      const f = chat('claude')
      expect(await f.say(`/model ${model}`)).toBe(
        `Model of this chat: ${model}. Other chats and new chats keep theirs. ` +
          'It is not in the model list of Bridge and goes to the CLI as you typed it.',
      )
      expect(f.picks).toEqual([{ type: 'session:change-model', model }])
    },
  )

  it('claude: an unlisted model has no borrowed window and the price of an unknown model', () => {
    expect(claudeNativeCapacity('claude-nova-7')).toEqual(unknownCapacity('command'))
    expect(anthropicRate('claude-nova-7')).toEqual(anthropicRate(undefined))
    expect(costForUsage({ input_tokens: 1_000_000 }, anthropicRate('claude-nova-7'))).toBe(3)
  })

  it.each(['/model claude-nova;rm', '/model claude-', '/model claude nova'])('claude: %j is refused', async (text) => {
    const f = chat('claude')
    expect(await f.say(text)).toContain('was not recognized')
    expect(f.picks).toEqual([])
  })

  it("claude: /model default and /effort auto are the catalog's defaults, not a change of the shared file", async () => {
    const f = chat('claude', { model: 'claude-haiku-5-5' })
    await f.say('/effort auto')
    await f.say('/model default')
    expect(f.picks).toEqual([
      { type: 'session:change-effort', effort: 'high' },
      { type: 'session:change-model', model: 'claude-opus-5-6' },
    ])
  })

  it.each(['claude', 'antigravity'] as const)(
    '%s: an unknown model changes nothing and is explained',
    async (engine) => {
      const f = chat(engine)
      expect(await f.say('/model opuss')).toMatch(
        /^Model opuss was not recognized, so this chat keeps its model\. Models: /,
      )
      expect(f.picks).toEqual([])
      expect(f.write).not.toHaveBeenCalled()
    },
  )

  it('says when a pick waits, was refused, changes nothing or has no client', async () => {
    expect(await chat('claude', {}, 'idle').say('/model haiku')).toBe(
      'Model of this chat: Haiku 5.5, once the current work ends. Other chats and new chats keep theirs.',
    )
    expect(await chat('claude', {}, { refused: 'Not now.' }).say('/effort low')).toBe('Not now.')
    const same = chat('claude')
    expect(await same.say('/model opus')).toBe('This chat already uses Opus 5.6.')
    expect(same.picks).toEqual([])
    expect(await chat('claude', {}, null).say('/model haiku')).toBe('Not changed: no client is connected to this chat.')
  })

  it('makes the pick once when the client sends the message again', async () => {
    const f = chat('claude')
    await f.say('/model haiku', 'once')
    await f.say('/model haiku', 'once')
    expect(f.picks).toHaveLength(1)
  })

  it.each([
    ['claude', '/model'],
    ['claude', '/effort'],
    ['claude', '/effort turbo'],
    ['claude', 'please /model haiku'],
    ['claude', '/modelling haiku'],
    ['antigravity', '/effort auto'],
    ['codex', '/model gpt-fake'],
  ] as const)('%s: %j is not a pick', (engine, text) => {
    expect(settingsCommand(chat(engine).session, text)).toBeUndefined()
  })
})
