import { vi } from 'vitest'
import type { PtySession } from '../types/pty'

/** A session as the core holds it while its CLI runs. */
export const runningSession = (id: string, extra: object = {}): PtySession =>
  ({
    id,
    pty: { kill: vi.fn(), pid: 1 },
    ws: { readyState: 1, send: vi.fn() },
    userName: 'tester',
    tokenId: 'token-1',
    settingsDir: '',
    cwd: '',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    mcpCallCount: 0,
    inputCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    contextTokens: 0,
    totalTokens: 0,
    mcpLog: [],
    mcpInitialized: true,
    mcpLastError: null,
    mcpToken: 'mcp-secret',
    outputBuffer: [],
    outputBufferBytes: 0,
    lastResizeAt: 0,
    consoleShrunk: false,
    registeredTools: [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
    cliConversationId: null,
    childSessions: [],
    ...extra,
  }) as unknown as PtySession
