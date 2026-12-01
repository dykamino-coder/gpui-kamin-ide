// `/effort <level>` typed as a chat message changes the level in the running
// CLI exactly like the effort selector's live path (session-ws
// session:change-effort), but only the selector did Bridge's bookkeeping: the
// chat kept showing the old level, the model was never told the new one
// (effort-note.ts) and a respawn restored the old one (INC-2026-0099). The
// engine's driver records it as a change the user already typed.

import type { PtySession } from './types'
import { typedEffort } from './live-switch'

/** Record a typed `/effort <level>`; `notify` tells the client. */
export function applyTypedEffort(
  session: PtySession,
  text: string,
  notify: (msg: Record<string, unknown>) => void,
): void {
  if (session.agentInput) return
  const effort = typedEffort(text)
  if (!effort) return
  const before = { model: session.model, effort: session.effort }
  // Loaded on use: the drivers and the selection stores pull the data-dir
  // stack, which the input path (session-io) must not load for every importer.
  void (async () => {
    const [{ engineDriver }, { engineOrLegacy }] = await Promise.all([
      import('./engine-drivers'),
      import('../engine/engines'),
    ])
    const outcome = await engineDriver(engineOrLegacy(session.engine)).changeSettings(
      session,
      { effort, typed: true },
      () => true,
    )
    if (outcome.kind !== 'applied') return
    const conversationId = session.cliConversationId
    if (conversationId) {
      const [{ rememberEffortSelection }, { rememberModelSelection }] = await Promise.all([
        import('./effort-selection'),
        import('./model-selection'),
      ])
      if (session.effort && session.effort !== before.effort) rememberEffortSelection(conversationId, session.effort)
      if (session.model && session.model !== before.model) rememberModelSelection(conversationId, session.model)
    }
    notify({
      type: 'session:model-changed',
      sessionId: session.id,
      model: session.model,
      effort: session.effort,
      inPlace: true,
    })
  })().catch(() => undefined)
}
