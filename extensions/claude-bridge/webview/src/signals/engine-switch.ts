// A chat's engine switch from the click to its outcome. The selector shows the
// picked engine and model the moment the user picks them, with the step the
// server reached, until the switch commits (the tab runs the new engine) or is
// refused (the tab keeps its engine and the reason is named). One switch runs
// at a time: a pick while one runs is not sent again.
import { effect, signal } from '@preact/signals'
import type { AgentEngine, KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { tabs } from './tabs'
import type { EngineSwitchStep } from '@kamin/bridge-contracts/engine-switch-timing'
import { showToast } from './toasts'

export interface RunningSwitch {
  engine: AgentEngine
  model: string
  /** `starting`: the joining engine starts; the server names the later steps. */
  step: 'starting' | EngineSwitchStep
  since: number
}

/** tabId → its running switch. */
export const engineSwitchByTab = signal<ReadonlyMap<string, RunningSwitch>>(new Map())

/** A switch the server never answers (a socket lost on the way) stops showing
 *  after this; a late answer still moves the tab. */
export const SWITCH_NO_ANSWER_MS = 120_000
const timers = new Map<string, ReturnType<typeof setTimeout>>()

function put(tabId: string, value: RunningSwitch | undefined): void {
  const next = new Map(engineSwitchByTab.peek())
  if (value) next.set(tabId, value)
  else next.delete(tabId)
  engineSwitchByTab.value = next
}

/** The user picked another engine's model: shown at once. False while one runs. */
export function beginEngineSwitch(tabId: string, engine: AgentEngine, model: string, engineName: string): boolean {
  if (engineSwitchByTab.peek().has(tabId)) return false
  put(tabId, { engine, model, step: 'starting', since: Date.now() })
  clearTimeout(timers.get(tabId))
  timers.set(tabId, setTimeout(() => {
    timers.delete(tabId)
    if (!engineSwitchByTab.peek().has(tabId)) return
    put(tabId, undefined)
    showToast({ type: 'error', title: 'Agent', message: `The switch to ${engineName} got no answer from the server.` })
  }, SWITCH_NO_ANSWER_MS))
  return true
}

export function engineSwitchReached(tabId: string, step: EngineSwitchStep): void {
  const running = engineSwitchByTab.peek().get(tabId)
  if (running && running.step !== step) put(tabId, { ...running, step })
}

/** What ends a running switch on the tab's session-restarted event: a restart (it committed) or a refusal.
 *  A chat that says it is `on` the engine it had only opened: the pick is still on its way. */
export function engineSwitchSettledBy(
  data: { inPlace?: boolean; engine?: string; engineNotice?: string; sessionId?: string; leaving?: boolean } | undefined,
  on?: string,
): boolean {
  if (data?.leaving) return false // the chat opened, or was refused something, before it moved
  if (data?.engineNotice && !data.sessionId) return true
  return data?.inPlace !== true && (!data?.engine || data.engine !== on)
}

/** The engine a message written now is for: the picked one while the chat moves to it. */
export const chatEngine = (tabId: string): AgentEngine | undefined =>
  engineSwitchByTab.value.get(tabId)?.engine ?? tabs.value.find((tab) => tab.id === tabId)?.engine

/** The switch committed or was refused (or the tab closed). */
export function endEngineSwitch(tabId: string): void {
  clearTimeout(timers.get(tabId))
  timers.delete(tabId)
  if (engineSwitchByTab.peek().has(tabId)) put(tabId, undefined)
}

/** What the selector says while a switch runs. */
export function engineSwitchLabel(step: RunningSwitch['step'], engineName: string, fromName: string): string {
  switch (step) {
    case 'starting':
      return `Starting ${engineName}…`
    case 'handover':
      return `Handing the chat to ${engineName}…`
    case 'stopping':
      return `Stopping ${fromName}…`
    case 'finishing':
      return `Opening the chat in ${engineName}…`
  }
}

/** The page's part: the steps the host relays, and the outcome. A switch ends on the tab's
 *  restart (it committed), on a refusal (named, the tab keeps its engine), or once the tab
 *  runs the picked engine some other way (a reconnect that started on it). */
export function installEngineSwitch(bridge: Pick<KaminBridgeApi, 'onEngineSwitchProgress'>): () => void {
  const unsubProgress = bridge.onEngineSwitchProgress?.((tabId, data) => engineSwitchReached(tabId, data.step)) ?? (() => {})
  const stopArrived = effect(() => {
    const running = engineSwitchByTab.value
    if (!running.size) return
    for (const tab of tabs.value) if (running.get(tab.id)?.engine === tab.engine) endEngineSwitch(tab.id)
  })
  return () => {
    unsubProgress()
    stopArrived()
  }
}