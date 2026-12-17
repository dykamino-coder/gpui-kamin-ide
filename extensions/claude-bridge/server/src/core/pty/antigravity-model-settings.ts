import { sessionCliControl } from './session-cli-control'
import { loadAntigravityModels } from './antigravity-catalog'
import { cachedAntigravityDefaultModel, loadAntigravityDefaultModel } from './antigravity-default-model'
import type { EngineModel, SettingsChange, SettingsOutcome } from './engine-driver'
import type { PtySession } from '../types/pty'
import { AGY_EFFORTS, agyEffortOf, agyVariant, agyModelEntries } from './antigravity-models'

const refused = (reason: string): SettingsOutcome => ({ kind: 'refused', reason })

/** EngineDriver.listModels of the Antigravity driver. */
export async function listAntigravityModels(preview?: (models: EngineModel[]) => void): Promise<EngineModel[]> {
  const models = await loadAntigravityModels()
  const cached = cachedAntigravityDefaultModel()
  if (cached) return agyModelEntries(models, cached)
  // The shared CLI runs commands serially. The selector can already show all
  // families and efforts while /model waits behind any pending usage read.
  const entries = agyModelEntries(models, undefined)
  preview?.(entries)
  const id = await loadAntigravityDefaultModel().catch(() => undefined)
  return id && models.some((m) => m.id === id) ? agyModelEntries(models, id) : entries
}

/** The Antigravity driver's model and effort change (antigravity-launch.ts). */
export async function changeAntigravitySettings(
  session: PtySession,
  change: SettingsChange,
  write: (text: string) => boolean,
): Promise<SettingsOutcome> {
  const inTurn = sessionCliControl(session)?.liveWork() === 'turn'
  if ('model' in change) {
    // agy's live `/model` also saves the pick as the default model of its home
    // (changelog 1.1.22), and Bridge runs one home for every chat of the
    // server: the chat's agy restarts with --model instead. A restart would
    // kill a running turn, so it waits for the turn to end.
    if (inTurn) return refused('Antigravity changes the model between turns: wait for this turn to end.')
    const models = await loadAntigravityModels().catch(() => null)
    if (!models) return refused('The Antigravity model list is unavailable; try again.')
    // Выбор семейства сохраняет усилие чата, если новое семейство его поддерживает.
    const model = (session.effort && agyVariant(models, change.model, session.effort)) || change.model
    return { kind: 'restart', model, effort: agyEffortOf(model)?.level ?? null }
  }
  const level = change.effort
  if (!(AGY_EFFORTS as readonly string[]).includes(level))
    return refused(`Unsupported effort level: ${level.slice(0, 32)}`)
  const model = session.model
  let variant: string | null = null
  if (model) {
    const models = await loadAntigravityModels().catch(() => null)
    if (!models) return refused('The Antigravity model list is unavailable; try again.')
    variant = agyVariant(models, model, level)
    if (!variant) return refused(`The Antigravity model ${model} does not offer ${level} effort.`)
  }
  const applied = (): SettingsOutcome => {
    if (variant) session.model = variant
    session.effort = level
    return { kind: 'applied' }
  }
  // The user's own `/effort` went to agy with the message: only Bridge follows.
  if (change.typed) return applied()
  if (variant === model && session.effort === level) return { kind: 'applied' }
  // agy ≥ 1.1.5 switches the variant in place with `/effort <level>`. Typed
  // input during a turn is not known to wait for it, so a change waits too.
  if (inTurn) return refused('Antigravity changes the effort between turns: wait for this turn to end.')
  if (session.cliConversationId && !session.isRestarting && write(`\x15/effort ${level}\r`)) return applied()
  // No conversation yet (agy may still be starting, nothing to lose) or a dead
  // CLI: the level is a launch flag — the variant id. For agy's own default
  // model, the launch resolves the variant before starting the interactive CLI.
  return { kind: 'restart', model: variant, effort: level }
}
