// `/model` typed in a ChatGPT chat. codex app-server has no command line of
// its own, so the chat's /model is Bridge's: the chat's model, or
// `/model <id>` — one of codex's models (model/list) for the next turns,
// applied and recorded as the model selector's live change (session-ws
// session:change-model): the driver's in-place change, the remembered choice,
// the switch note for the model and the client's selector.
import type { CodexModelOption } from '../codex/model-list'
import type { PtySession } from '../types/pty'

export async function codexModelCommand(
  session: PtySession,
  args: string,
  models: readonly CodexModelOption[],
): Promise<string> {
  const wanted = args.trim()
  const names = models.map((option) => option.model).join(', ')
  const choices = names ? `: ${names}` : ''
  if (!wanted) return `Model: ${session.model ?? 'the codex default'}. Send /model <id> to change it${choices}.`
  const next = models.find((option) => option.model === wanted || option.id === wanted)
  if (!next) return `${wanted} is not a ChatGPT model of this server. Models${choices || ': none listed'}.`
  if (next.model === session.model) return `Model: ${next.model} already.`
  const before = { model: session.model, effort: session.effort }
  // Loaded on use: the driver imports this chat's module.
  const [{ engineDriver }, { canChangeSettings, rememberApplied, unavailable }, { sendToClient }] = await Promise.all([
    import('./engine-drivers'),
    import('./live-settings'),
    import('./session-io'),
  ])
  if (!canChangeSettings(session, true)) return unavailable
  const outcome = await engineDriver('codex').changeSettings(session, { model: next.model }, () => true)
  if (outcome.kind === 'refused') return outcome.reason
  await rememberApplied(session, before, true)
  sendToClient(session.ws, {
    type: 'session:model-changed',
    sessionId: session.id,
    model: session.model,
    effort: session.effort,
    inPlace: true,
  })
  return `Model: ${next.model} from the next turn.`
}
