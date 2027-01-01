import type { SessionTabPorts } from '@kamin/bridge-client/host'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import WebSocket from 'ws'

const todos = { historyChanged: () => {}, restoreMirror: () => {}, nextSession: () => todos }
/** A host without tools, shells or notices: only what the tab itself sends. */
export const ports = {
  socket: nodeSocketFactory(WebSocket as never),
  generation: 0,
  notices: { offerChoice: () => {}, closeChoice: () => {}, deliveryFailed: () => {} },
  skills: async () => [],
  helpCard: () => null,
  permissionRules: () => ({}),
  todos: () => todos,
  workingDirectory: (cwd: string) => cwd,
  commands: () => ({
    action: () => undefined,
    dispose: () => undefined,
    receiveFrame: () => undefined,
    reset: () => undefined,
  }),
  shells: { prewarm: async () => {}, snapshot: () => [], stop: () => {}, disposeAll: () => {} },
  refreshComponents: async () => {},
  journal: () => ({ id: async () => 'journal', pending: async () => [] }),
} as unknown as SessionTabPorts<never>
