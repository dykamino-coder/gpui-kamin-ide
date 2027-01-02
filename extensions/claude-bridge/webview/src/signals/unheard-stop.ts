// What became of the person's Stop of the running turn. The host says it of the chat,
// the same to every view (packages/client/host/turn-stop.ts). Only a page that lost the
// host itself, a browser, keeps its own Stop: the host may never have heard of it.
import { effect, signal, type Signal } from '@preact/signals'
import type { TurnStopState } from '@kamin/bridge-client/protocol'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { workspaceOnline } from './connection'
import { forgetStreaming } from './jsonl-streaming'
import { removeTabValue } from './tab-value'
import { tabWorking } from './ui'

type Stops = Signal<Map<string, TurnStopState>>
const told: Stops = signal(new Map())
const own: Stops = signal(new Map())

function set(stops: Stops, tabId: string, state: TurnStopState): void {
  stops.value = new Map(stops.peek()).set(tabId, state)
  // The answer was frozen for the stop. If it goes on, it is shown going on.
  if (state === 'lost') forgetStreaming(tabId)
}

/** The person stops the turn of this chat. */
export function stopAsked(tabId: string): void {
  if (tabWorking.peek().get(tabId)) set(own, tabId, workspaceOnline.peek() ? 'asked' : 'lost')
}

/** The host tells what it knows of the Stop. `null` may speak of an earlier one. */
export function stopTold(tabId: string, state: TurnStopState | null): void {
  if (!state) return removeTabValue(told, tabId)
  removeTabValue(own, tabId)
  set(told, tabId, state)
}

/** The chat says whether its agent works. */
export function stopAnswered(tabId: string, working: boolean): void {
  if (!working) removeTabValue(own, tabId)
  else if (own.peek().get(tabId) === 'lost') set(own, tabId, 'missed')
}

export function forgetStop(tabId: string): void {
  removeTabValue(told, tabId)
  removeTabValue(own, tabId)
}

/** The person has read it, in this view: none says it any more. */
export function dismissStop(bridge: KaminBridgeApi, tabId: string): void {
  forgetStop(tabId)
  bridge.dismissStop(tabId)
}

/** Whether to say so: the chat is back, and its agent works. */
export const stopMissed = (tabId: string): boolean =>
  workspaceOnline.value && (told.value.get(tabId) === 'missed' || own.value.get(tabId) === 'missed')

effect(() => {
  for (const [tabId, state] of own.value) if (state !== 'lost' && !workspaceOnline.value) set(own, tabId, 'lost')
})