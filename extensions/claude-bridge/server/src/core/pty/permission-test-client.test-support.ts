import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { expect } from 'vitest'
import { selectEngineHooks } from '../hooks/hook-capabilities'
import { registerSessionHooks } from '../hooks/registry'
import type { PtySession } from '../types/pty'
import { EventEmitter } from 'node:events'
import { handleLocalHookResponse } from '../hooks/dispatcher'

export function client(output = '', exitCode = 0) {
  const frames: any[] = []
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(raw: string) {
      const msg = JSON.parse(raw)
      frames.push(msg)
      if (msg.type === 'hook:execute')
        queueMicrotask(() =>
          handleLocalHookResponse(ws, msg.requestId, {
            stdout: output,
            stderr: 'private',
            exitCode,
            outcome: exitCode ? 'error' : 'success',
            durationMs: 1,
          }),
        )
    },
  })
  return { frames, ws }
}

export const sid = 'permission-test'
export function setup(
  engine: 'codex' | 'antigravity' | 'claude',
  output = '',
  exitCode = 0,
  matcher = 'Write',
  condition?: string,
) {
  const { frames, ws } = client(output, exitCode)
  const session = {
    id: sid,
    engine,
    ws,
    cliConversationId: 'conversation',
    cwd: '/work',
    mcpCallCount: 0,
    launchConfig: { permissionMode: 'plan' },
    pendingElicitations: new Map(),
  } as unknown as PtySession
  const source = { kind: 'user' as const, client: true as const }
  const selected = selectEngineHooks(
    engine,
    {
      PermissionRequest: [
        { matcher, hooks: [{ type: 'command', command: 'audit', ...(condition ? { if: condition } : {}) }] },
      ],
    },
    source,
  )
  expect(selected.notices).toEqual([])
  for (const hook of registerSessionHooks(sid, selected.hooks, source).values()) {
    if (capabilitiesOf(engine)?.hookMark) hook.bridgeHook = hook.codexToolHook = true
    if (capabilitiesOf(engine)?.hookMark === 'antigravityHook') hook.antigravityHook = true
  }
  return { session, frames }
}
