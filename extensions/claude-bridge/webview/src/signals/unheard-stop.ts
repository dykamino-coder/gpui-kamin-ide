// A Stop that left just before its connection was lost. Nobody can say whether
// it arrived, so the chat does not show the turn as stopped: when the chat is
// back and its agent still works, the person is told (UnheardStopNotice).
import { effect, signal } from '@preact/signals'
import { workspaceOnline } from './connection'
import { forgetStreaming } from './jsonl-streaming'
import { removeTabValue } from './tab-value'
import { tabs } from './tabs'
import { tabWorking } from './ui'

/** `asked`: on its way; `lost`: its connection is gone; `missed`: the agent works on after that. */
export const stops = signal<Map<string, 'asked' | 'lost' | 'missed'>>(new Map())

const broken = (tabId: string) => !workspaceOnline.value || tabs.value.find(tab => tab.id === tabId)?.status !== 'connected'
const set = (tabId: string, state: 'asked' | 'lost' | 'missed') => { stops.value = new Map(stops.peek()).set(tabId, state) }

function lose(tabId: string): void {
  set(tabId, 'lost')
  // The answer was frozen for the stop. If it goes on, it is shown going on.
  forgetStreaming(tabId)
}

/** The person stops the turn of this chat. */
export function stopAsked(tabId: string): void {
  if (!tabWorking.peek().get(tabId)) return
  if (broken(tabId)) lose(tabId)
  else set(tabId, 'asked')
}

/** The chat says whether its agent works. */
export function stopAnswered(tabId: string, working: boolean): void {
  if (!working) forgetStop(tabId)
  else if (stops.peek().get(tabId) === 'lost') set(tabId, 'missed')
}

export const forgetStop = (tabId: string): void => removeTabValue(stops, tabId)

/** Whether to say so: the chat is back, and its agent works. */
export const stopMissed = (tabId: string): boolean => stops.value.get(tabId) === 'missed' && !broken(tabId)

effect(() => {
  for (const [tabId, state] of stops.value) if (state === 'asked' && broken(tabId)) lose(tabId)
})
