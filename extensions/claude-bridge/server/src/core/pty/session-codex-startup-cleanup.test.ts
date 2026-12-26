import { state, runtimeMod } from './session-codex-fixture.test-support'
import { expect, it, vi } from 'vitest'
import path from 'node:path'
import { CodexAgentSession } from '../codex/codex-session'
import { CodexSessionBinding } from './codex-session-binding'
import { createCodexSession } from './session-codex'

it('stops the thread and disposes its binding when registration throws', async () => {
  const stop = vi.spyOn(CodexAgentSession.prototype, 'stop')
  const dispose = vi.spyOn(CodexSessionBinding.prototype, 'dispose')
  try {
    await expect(
      createCodexSession(
        { readyState: 1, send() {} } as never,
        'fixture',
        'tok-a',
        { engine: 'codex' },
        { settingsDir: path.join(state.home, 'failed-start'), resumeNotFound: false },
        {
          runtime: runtimeMod.codexRuntime(),
          register() {
            throw new Error('registration unavailable')
          },
          finalizeExit() {},
          recordCompactLink() {},
        },
      ),
    ).rejects.toThrow('registration unavailable')
    expect(stop).toHaveBeenCalled()
    expect(dispose).toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
  }
})
