import type { KaminBridgeApi, LayoutState } from '@kamin/bridge-contracts/types'
import type { Owners } from './reading-key'
import { bindPlaces, restorePlaces, save } from './scroll-memory'
import { bindStepChoices, restoreSteps } from './turn-steps'

/** The start reply precedes the first layout of the rows. */
export function restoreReading(reading: LayoutState['reading'], owners?: Owners): void {
  restoreSteps(reading?.steps, owners)
  restorePlaces(reading?.places, owners)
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
