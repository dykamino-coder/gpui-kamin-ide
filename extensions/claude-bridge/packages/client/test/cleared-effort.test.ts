import { expect, it, vi } from 'vitest'
import { TabEngine, type EngineHost } from '../session/tab-engine.js'

function openChat() {
  const infoChanged = vi.fn()
  const config = { engine: 'antigravity', model: 'gemini-4-neon-high', effort: 'high' }
  const engine = new TabEngine(
    {
      legacyEngine: 'claude',
      knownEngines: [],
      port: { send: () => true },
      permissions: {},
      config,
      authenticated: () => true,
      socketOpen: () => true,
      identityHeld: () => false,
      pendingNewConversation: () => false,
      conversationId: () => 'chat',
      engines: () => [],
      basePrompt: () => undefined,
      entries: () => [],
      infoChanged,
    } as unknown as EngineHost,
    config as EngineHost['config'],
  )
  engine.noteSessionInfo('high', 'gemini-4-neon-high', { type: 'session:created' })
  return { engine, infoChanged }
}

it('does not ask for the old effort again once the session says it runs without one', () => {
  const { engine, infoChanged } = openChat()
  expect(engine.startFields().effort).toBe('high')

  engine.noteSessionInfo(null, 'claude-sonnet-5', { type: 'session:restarted' })

  expect(engine.lastEffort).toBeNull()
  expect(engine.startFields()).not.toHaveProperty('effort')
  expect(infoChanged).toHaveBeenLastCalledWith(null, 'claude-sonnet-5')
})

it('keeps the effort when a report leaves it out', () => {
  const { engine } = openChat()
  engine.noteSessionInfo(undefined, undefined, { type: 'session:created' })
  expect(engine.startFields().effort).toBe('high')
})
