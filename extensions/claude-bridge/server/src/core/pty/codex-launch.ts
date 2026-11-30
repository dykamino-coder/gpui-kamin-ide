// ============================================================================
// Codex engine driver: a thread on the shared codex app-server
// (session-codex.ts), behind a virtual PTY.
// ============================================================================

import { codexRuntime } from '../codex/codex-runtime'
import { restartSegmentFresh } from '../conversation/conversation'
import type { EngineDriver } from './engine-driver'
import { createCodexSession } from './session-codex'

export const codexDriver: EngineDriver = {
  id: 'codex',
  resume: 'native',
  async launch({ ws, userName, tokenId, config, settingsDir, resumeNotFound, manifest, host, signal }) {
    // A conversation's codex segment never ends in "not found": its history
    // is in the unified log, so a lost thread continues in a new one.
    if (manifest) config.noSpawnOnNotFound = false
    const codex = await createCodexSession(
      ws,
      userName,
      tokenId,
      config,
      { settingsDir, resumeThreadId: config.resumeConversationId, resumeNotFound },
      {
        runtime: codexRuntime(),
        register: host.register,
        finalizeExit: host.finalizeExit,
        recordCompactLink: host.recordCompactLink,
      },
      signal,
    )
    if (manifest && (codex.resumedOnFreshThread || codex.resumeNotFound)) {
      // The new thread has none of the segment's context: it gets the whole
      // conversation with its first turn, and the client keeps the chat.
      await restartSegmentFresh(manifest)
      codex.resumeNotFound = false
      codex.resumedOnFreshThread = false
    }
    return codex
  },
  // Codex reads the selector's levels; its top level is `xhigh`.
  switchEffort: (effort) => (effort === 'max' ? 'xhigh' : effort),
}
