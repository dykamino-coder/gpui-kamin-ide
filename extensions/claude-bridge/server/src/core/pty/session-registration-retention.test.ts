import v8 from 'node:v8'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession, SessionConfig } from '../types/pty'

let announced: { continues?: string } | undefined
vi.mock('./session-io', () => ({
  sendToClient: (_ws: unknown, frame: { continues?: string }) => {
    announced = { continues: frame.continues }
  },
}))
vi.mock('../hooks/hook-notices', () => ({ flushHookNotices: () => {} }))
vi.mock('./mcp-tasks', () => ({ startMcpTaskDelivery: () => {} }))
vi.mock('./session-title-resume', () => ({ seedResumedSessionTitle: async () => {} }))
vi.mock('./session-title', () => ({ fileConversationTitle: () => {} }))
import { registerStartingSession } from './session-registration'
import { closeConversationIdentity, declareConversationIdentity } from './session-conversation-identity'

v8.setFlagsFromString('--expose-gc')
const collect = vm.runInNewContext('gc') as () => void

async function replace(
  engine: AgentEngineId,
  handoff: 'replacement' | 'wake',
  cycle: number,
  sessions: Map<string, PtySession>,
  retainedConfigs: SessionConfig[],
): Promise<WeakRef<PtySession>> {
  const id = `${engine}-${cycle}`
  const previous = {
    id: `previous-${id}`,
    cliConversationId: `conversation-${id}`,
    registeredTools: [{ name: 'tool' }],
    registeredResources: [{ uri: 'resource' }],
    registeredResourceTemplates: [{ name: 'template' }],
    registeredPrompts: [{ name: 'prompt' }],
    outputBuffer: ['retired output'],
  } as PtySession
  const config: SessionConfig = {
    ...(handoff === 'replacement' ? { replaces: previous } : {}),
    carryRegistrations: previous,
  }
  const session = {
    id,
    state: 'running',
    ws: { readyState: 1 },
    cliConversationId: null,
    registeredTools: previous.registeredTools,
    registeredResources: previous.registeredResources,
    registeredResourceTemplates: previous.registeredResourceTemplates,
    registeredPrompts: previous.registeredPrompts,
    launchConfig: { ...config, carryRegistrations: undefined },
  } as PtySession
  registerStartingSession(sessions, session, config, engine, undefined, false, () => {})
  declareConversationIdentity(session, `successor-${id}`)
  expect(announced?.continues).toBe(handoff === 'replacement' ? `conversation-${id}` : undefined)
  closeConversationIdentity(session)
  expect(session.registeredTools).toBe(previous.registeredTools)
  expect(session.registeredResources).toBe(previous.registeredResources)
  expect(session.registeredResourceTemplates).toBe(previous.registeredResourceTemplates)
  expect(session.registeredPrompts).toBe(previous.registeredPrompts)
  // Drivers keep their original config in callbacks; the live session keeps a snapshot.
  retainedConfigs.push(config)
  return new WeakRef(previous)
}

describe.each<AgentEngineId>(['claude', 'codex', 'antigravity'])('%s registration handoff', (engine) => {
  it.each(['replacement', 'wake'] as const)(
    '%s keeps catalogs without retaining twenty retired owners',
    async (handoff) => {
      const sessions = new Map<string, PtySession>()
      const configs: SessionConfig[] = []
      const retired = []
      for (let cycle = 0; cycle < 20; cycle++) retired.push(await replace(engine, handoff, cycle, sessions, configs))
      for (let round = 0; round < 3; round++) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        collect()
      }
      expect(retired.filter((session) => session.deref())).toHaveLength(0)
      expect(sessions.size).toBe(20)
      expect(configs).toHaveLength(20)
      for (const config of [...configs, ...[...sessions.values()].map((session) => session.launchConfig!)]) {
        expect(config.replaces).toBeUndefined()
        expect(config.carryRegistrations).toBeUndefined()
      }
    },
  )
})
