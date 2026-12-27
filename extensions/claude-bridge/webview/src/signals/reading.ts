import { effect } from '@preact/signals'
import type { KaminBridgeApi, LayoutState } from '@kamin/bridge-contracts/types'
import { readingKey, type Owners } from './reading-key'
import { receivedPlaces } from './restored-places'
import { tabs } from './tabs'
import { adoptPlaces, bindPlaces, endPlaces, namePlace, restorePlaces, save } from './scroll-memory'
import { bindStepChoices, endSteps, nameSteps, restoreSteps, stepMark } from './turn-steps'

// What this page holds of a chat's place and folds lives as long as the tab it
// was read in. The host keeps it for the connection, and gives it to the next tab.
let asked = 0
let applied = 0

/** A read of the reading state that starts now. */
export interface ReadingAsk {
  turn: number
  /** The folds this page has changed by now: the reply knows them. */
  since: number
}
export const askReading = (): ReadingAsk => ({ turn: ++asked, since: stepMark() })

/** The page or the open folder went away: no reply asked before is for it any more. */
export const dropReplies = (): void => { applied = asked }

/** The one way a reply of the host gets into the page. An older one than the last does not. */
export function takeReading({ turn, since }: ReadingAsk, reading: LayoutState['reading'], owners?: Owners): void {
  if (turn <= applied) return
  applied = turn
  if (!reading) return
  const snapshot = reading.owners ?? owners
  restoreSteps(reading.steps, snapshot, since)
  restorePlaces(reading.places, snapshot)
}

const pair = ({ id, conversationId }: Owners[number]) => JSON.stringify([id, conversationId])

/** Follows the open chats. `initial`: those the start reply has covered. A resumed chat can
 *  acquire its conversation id after the page and even its rows have mounted. */
export function watchReading(bridge: Pick<KaminBridgeApi, 'getLayout'>, initial: Owners): () => void {
  let open: Owners = initial
  adoptPlaces(initial)
  const stop = effect(() => {
    const now = tabs.value.map(({ id, conversationId }) => ({ id, conversationId }))
    const before = new Set(open.map(pair))
    const still = new Set(now.map(pair))
    const kept = new Set(now.filter(t => before.has(pair(t))).map(t => readingKey(t.id, now)))
    const ended = open.filter(t => !still.has(pair(t))).map(t => readingKey(t.id, open)).filter(owner => !kept.has(owner))
    const fresh = now.filter(t => !before.has(pair(t)))
    const last = new Map(open.map(t => [t.id, t]))
    // Its first conversation id names the chat a tab already shows: what was read goes on under it.
    const named = fresh.filter(t => t.conversationId && last.has(t.id) && !last.get(t.id)!.conversationId)
    const reused = fresh.filter(t => last.has(t.id) && !named.includes(t))
    const ask = askReading()
    open = now
    for (const { id } of named) {
      namePlace(id, readingKey(id, now))
      nameSteps(id, readingKey(id, now))
    }
    if (ended.length) {
      save()
      endPlaces(ended)
      endSteps(ended)
    }
    adoptPlaces(fresh)
    // A reused, mounted tab needs its own local place even when there is
    // nothing newer to restore from the host.
    receivedPlaces(reused.map(t => t.id))
    if (!fresh.some(t => t.conversationId) || !bridge.getLayout) return
    void bridge.getLayout().then(layout => {
      // Older hosts return bare tab ids. Never rebind a reply to the new
      // occupant of a tab while the layout read was in flight.
      if (!layout?.reading?.owners && now.some(t => !open.some(o => pair(o) === pair(t)))) return
      takeReading(ask, layout?.reading, now)
    }, () => { /* Keep the local reading state if the host is unavailable. */ })
  })
  return () => { dropReplies(); stop() }
}

export function bindReading(bridge: Pick<KaminBridgeApi, 'setLayout'>): () => void {
  const write = (change: LayoutState) => bridge.setLayout?.(change)
  bindPlaces(write)
  bindStepChoices(write)
  // Flush before the browser entry closes its socket in the bubble phase.
  window.addEventListener('pagehide', save, true)
  return () => {
    window.removeEventListener('pagehide', save, true)
    save()
    bindPlaces()
    bindStepChoices()
  }
}
