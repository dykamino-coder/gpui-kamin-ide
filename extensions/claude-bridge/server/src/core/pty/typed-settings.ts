// `/model <name>` and `/effort <level>` sent as a chat message are picks of the
// chat's selector. Left to the engine's CLI they would also be saved as the
// default of its home folder, which every chat of the server shares (Claude
// Code: `model` / `modelSettings` in user settings,
// code.claude.com/docs/en/model-config; agy: changelog 1.1.22). So the CLI
// never sees them: the pick goes the selector's way (session:change-model,
// session:change-effort) and the chat shows the answer. Without an argument, or
// with one that is not a level, the command stays the CLI's own.

import type { ClientToServerMsg } from '../types/ws'
import type { PtySession } from '../types/pty'
import { engineOrLegacy } from '../engine/engines'
import { settingsPending } from './deferred-settings'
import type { EngineDriver, EngineModel } from './engine-driver'
import { engineDriver } from './engine-drivers'
import { isEffortLevel } from './live-switch'

export type SettingsPick = Extract<ClientToServerMsg, { type: 'session:change-model' | 'session:change-effort' }>
/** Taken now, taken when the current work ends, or refused with the reason. */
export type PickAnswer = 'now' | 'idle' | { refused: string }
export type Selector = (pick: SettingsPick, answer: (answer: PickAnswer) => void) => void

export interface SettingsCommand {
  setting: 'model' | 'effort'
  value: string
}

const selectors = new WeakMap<PtySession, Selector>()

/** The selector of the client that sends this session's messages. */
export function bindSelector(session: PtySession, selector: Selector): void {
  selectors.set(session, selector)
}

/** The pick a chat message makes; undefined: the message is not one. */
export function settingsCommand(session: PtySession, text: string): SettingsCommand | undefined {
  const [, setting, value] = /^\s*\/(model|effort)\s+(\S(?:.*\S)?)\s*$/.exec(text) ?? []
  if (!setting || !value) return
  const typed = engineDriver(engineOrLegacy(session.engine)).typedSettings
  if (!typed) return
  if (setting === 'model') return { setting, value }
  const level = value.toLowerCase()
  if (isEffortLevel(level) || (level === 'auto' && typed.autoEffort)) return { setting: 'effort', value: level }
}

/** The catalog's model with this id, name or alias; `default` is its default. */
function namedModel(driver: EngineDriver, models: readonly EngineModel[], name: string): string | undefined {
  const wanted = name.toLowerCase()
  if (wanted === 'default') return models.find((entry) => entry.isDefault)?.model
  for (const entry of models) {
    if ([entry.id, entry.model, entry.displayName].some((known) => known.toLowerCase() === wanted)) return entry.model
    const variant = Object.values(entry.efforts ?? {}).find((id) => id.toLowerCase() === wanted)
    if (variant) return variant
  }
  return driver.typedSettings?.modelAlias?.(name)
}

/** Make the pick the selector would make; resolves to what the chat shows. */
export async function pickTyped(session: PtySession, command: SettingsCommand): Promise<string> {
  const driver = engineDriver(engineOrLegacy(session.engine))
  const models = (await driver.listModels?.()) ?? []
  const listed = (model: string) =>
    models.find((entry) => entry.model === model || Object.values(entry.efforts ?? {}).includes(model))
  const nameOf = (model: string) => models.find((entry) => entry.model === model)?.displayName ?? model
  let pick: SettingsPick
  let what: string
  let unlisted = ''
  if (command.setting === 'model') {
    const model = namedModel(driver, models, command.value)
    if (!model) {
      const names = models.map((entry) => entry.id).join(', ')
      return `Model ${command.value} was not recognized, so this chat keeps its model. Models: ${names || 'none listed'}.`
    }
    if (session.model === model && !settingsPending(session)) return `This chat already uses ${nameOf(model)}.`
    pick = { type: 'session:change-model', model }
    what = `Model of this chat: ${nameOf(model)}`
    if (!listed(model)) unlisted = ' It is not in the model list of Bridge and goes to the CLI as you typed it.'
  } else {
    const current = models.find((entry) => entry.model === session.model) ?? models.find((entry) => entry.isDefault)
    const effort = command.value === 'auto' ? (current?.defaultReasoningEffort ?? 'high') : command.value
    pick = { type: 'session:change-effort', effort }
    what = `Reasoning effort of this chat: ${effort}`
  }
  const answer = await new Promise<PickAnswer>((resolve) => {
    const selector = selectors.get(session)
    if (selector) selector(pick, resolve)
    else resolve({ refused: 'Not changed: no client is connected to this chat.' })
  })
  if (typeof answer === 'object') return answer.refused
  return `${what}${answer === 'idle' ? ', once the current work ends' : ''}. Other chats and new chats keep theirs.${unlisted}`
}
