// `/effort <level>` typed as a chat message changes the level in the running
// CLI exactly like the effort selector's live path (session-ws
// session:change-effort), but only the selector did Bridge's bookkeeping: the
// chat kept showing the old level, the model was never told the new one
// (effort-note.ts) and a respawn restored the old one (INC-2026-0099). The
// engine's driver records it as a change the user already typed.

import { warnLog } from '../logging'
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type { PtySession } from '../types/pty'
import { isSafeModelId, typedEffort } from './live-switch'

/** Record a typed `/effort <level>`; `notify` tells the client. */
export function applyTypedEffort(session: PtySession, text: string, notify: (msg: ServerMessage) => void): void {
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
  })().catch((error) => warnLog('Applying a typed effort failed', { sessionId: session.id, err: String(error) }))
}

/** `/model <name>` typed as a chat message: the model it names, else null.
 *  `default` is left out: what it resolves to is the CLI's to decide. */
export function typedModel(text: string): string | null {
  const name = /^\s*\/model\s+(\S+)\s*$/.exec(text)?.[1]
  return name && name !== 'default' && isSafeModelId(name) ? name : null
}

/** Record a `/model <name>` the user typed into a Claude chat. The CLI applies
 *  it itself (and, natively, saves it as the user's default); Bridge only
 *  learns the chat's model. A Bridge pick restarts the CLI with `--model`
 *  (claude-turn.ts changeClaudeSettings), so a stale model here would undo the
 *  user's own switch at the next pick or respawn. */
export function applyTypedModel(session: PtySession, text: string, notify: (msg: ServerMessage) => void): void {
  if (session.agentInput) return
  const model = typedModel(text)
  if (!model || model === session.model) return
  void (async () => {
    const [{ engineDriver }, { engineOrLegacy }] = await Promise.all([
      import('./engine-drivers'),
      import('../engine/engines'),
    ])
    if (!engineDriver(engineOrLegacy(session.engine)).typedModelCommand) return
    const before = session.model ?? null
    session.model = model
    const conversationId = session.cliConversationId
    if (conversationId) (await import('./model-selection')).rememberModelSelection(conversationId, model)
    await (await import('./model-switch-record')).recordInPlaceModelSwitch(session, before, model)
    notify({ type: 'session:model-changed', sessionId: session.id, model, effort: session.effort, inPlace: true })
  })().catch((error) => warnLog('Applying a typed model failed', { sessionId: session.id, err: String(error) }))
}
