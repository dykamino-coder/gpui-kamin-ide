import v8 from 'node:v8'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

vi.mock('./session-mcp-call', () => ({
  pendingMcpCalls: new Map(),
}))
vi.mock('./mcp-call-report', () => ({ reconcileReportedCalls: () => {}, holdForPerson: () => {} }))
vi.mock('./mcp-tasks', () => ({ mcpTasks: { commands: async () => [], get: async () => undefined } }))
vi.mock('./session-io', () => ({ sendToClient: () => {} }))
import { acceptCommandReport, commandOutput, commandSnapshot } from './commands'

v8.setFlagsFromString('--expose-gc')
const collect = vm.runInNewContext('gc') as () => void
const report = {
  calls: [],
  shells: [{ id: 'shell:1', tool: 'Bash', command: 'wait', startedAt: 1, running: true, output: 'tail' }],
}

async function retainClosedReport(id: string, engine: string): Promise<WeakRef<PtySession['ws']>> {
  const session = { id, engine, mcpEndpoint: { id }, ws: { readyState: 1 } } as PtySession
  await acceptCommandReport(session, report)
  expect((await commandSnapshot(session)).commands[0]?.status).toBe('running')
  ;(session.ws as { readyState: number }).readyState = 3
  return new WeakRef(session.ws)
}

describe.each(['claude', 'codex', 'antigravity'])('%s command report ownership', (engine) => {
  it('retains command metadata without retaining twenty closed executor sockets', async () => {
    const sockets = []
    for (let cycle = 0; cycle < 20; cycle++) {
      sockets.push(await retainClosedReport(`${engine}-retention-${cycle}`, engine))
    }
    // Weak targets survive their current job. Leave it before forcing collection.
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      collect()
    }
    expect(sockets.filter((socket) => socket.deref())).toHaveLength(0)
    for (let cycle = 0; cycle < 20; cycle++) {
      const id = `${engine}-retention-${cycle}`
      const resumed = { id, mcpEndpoint: { id }, ws: { readyState: 1 } } as PtySession
      expect((await commandSnapshot(resumed)).commands[0]).toMatchObject({
        command: 'wait',
        status: 'disconnected',
      })
      expect(await commandOutput(resumed, 'shell:1')).toBe('tail')
      await acceptCommandReport(resumed, report)
      expect((await commandSnapshot(resumed)).commands[0]?.status).toBe('running')
    }
  })
})
