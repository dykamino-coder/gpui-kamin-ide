import { effect } from '@preact/signals'
import type { KaminBridgeApi, LayoutState } from '@kamin/bridge-contracts/types'
import type { Owners } from './reading-key'
import { receivedPlaces } from './restored-places'
import { tabs } from './tabs'
import { bindPlaces, restorePlaces, save } from './scroll-memory'
import { bindStepChoices, restoreSteps, stepReset } from './turn-steps'

export function restoreReading(reset: number, reading: LayoutState['reading'], owners?: Owners): void {
  const snapshot = reading?.owners ?? owners
  if (reset === stepReset) restoreSteps(reading?.steps, snapshot)
  restorePlaces(reading?.places, snapshot)
}

const identities = (owners: Owners) => new Map(owners.map(t => [t.id, t.conversationId]))

// The start reply covers only the tabs already open. A resumed chat can
// acquire its conversation id after the page and even its rows have mounted.
export function watchReading(bridge: Pick<KaminBridgeApi, 'getLayout'>, initial: Owners) {
  let known = identities(initial)
  let generation = 0
  const stop = effect(() => {
    const owners = tabs.value.map(({ id, conversationId }) => ({ id, conversationId }))
    const changed = owners.filter(t => known.get(t.id) !== t.conversationId)
    // A reused, mounted tab needs its own local place even when there is
    // nothing newer to restore from the host.
    receivedPlaces(changed.filter(t => known.has(t.id)).map(t => t.id))
    known = identities(owners)
    if (!changed.some(t => t.conversationId) || !bridge.getLayout) return
    const ticket = ++generation
    const reset = stepReset
    void bridge.getLayout().then(layout => {
      if (generation !== ticket || !layout?.reading) return
      // Older hosts return bare tab ids. Never rebind a reply to the new
      // occupant of a tab while the layout read was in flight.
      if (!layout.reading.owners && owners.some(t => known.get(t.id) !== t.conversationId)) return
      restoreReading(reset, layout.reading, owners)
    }, () => { /* Keep the local reading state if the host is unavailable. */ })
  })
  return () => { generation++; stop() }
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
