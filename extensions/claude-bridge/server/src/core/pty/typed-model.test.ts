import { beforeEach, describe, expect, it, vi } from 'vitest'

// A `/model <name>` the user types goes to the CLI as is; Bridge only learns
// the chat's model, so a later pick or respawn does not undo the user's switch.

const h = vi.hoisted(() => ({
  remember: vi.fn(),
  record: vi.fn(async () => undefined),
}))
vi.mock('./model-selection', () => ({ rememberModelSelection: h.remember }))
vi.mock('./model-switch-record', () => ({ recordInPlaceModelSwitch: h.record }))

import { applyTypedModel, typedModel } from './typed-effort'
import type { PtySession } from '../types/pty'

function session(fields: Partial<PtySession> = {}): PtySession {
  return {
    id: 's1',
    engine: 'claude',
    model: 'sonnet',
    effort: 'high',
    cliConversationId: 'conv-1',
    ...fields,
  } as PtySession
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  h.remember.mockClear()
  h.record.mockClear()
})

describe('typedModel', () => {
  it.each([
    ['/model haiku', 'haiku'],
    ['  /model claude-opus-5-5  ', 'claude-opus-5-5'],
    ['/model', null],
    ['/model default', null],
    ['/model a b', null],
    ['please /model haiku', null],
  ])('%j names %j', (text, model) => {
    expect(typedModel(text)).toBe(model)
  })
})

describe('applyTypedModel', () => {
  it("records the user's typed model for a Claude chat and tells the client", async () => {
    const s = session()
    const notify = vi.fn()
    applyTypedModel(s, '/model haiku', notify)
    await settle()
    expect(s.model).toBe('haiku')
    expect(h.remember).toHaveBeenCalledWith('conv-1', 'haiku')
    expect(h.record).toHaveBeenCalledWith(s, 'sonnet', 'haiku')
    expect(notify).toHaveBeenCalledWith({
      type: 'session:model-changed',
      sessionId: 's1',
      model: 'haiku',
      effort: 'high',
      inPlace: true,
    })
  })

  it('leaves other engines, the same model and plain messages alone', async () => {
    const notify = vi.fn()
    const codex = session({ engine: 'codex', model: 'gpt-5.5' })
    applyTypedModel(codex, '/model haiku', notify)
    applyTypedModel(session(), '/model sonnet', notify)
    applyTypedModel(session(), 'switch to haiku', notify)
    await settle()
    expect(codex.model).toBe('gpt-5.5')
    expect(h.remember).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })
})
