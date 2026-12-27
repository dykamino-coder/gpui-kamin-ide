import type { KaminBridgeApi, LayoutState } from '@kamin/bridge-contracts/types'
import { bindPlaces, restorePlaces, save } from './scroll-memory'
import { bindStepChoices, restoreSteps } from './turn-steps'

/** The start reply precedes the first layout of the rows. */
export function restoreReading(reading: LayoutState['reading']): void {
  restoreSteps(reading?.steps)
  restorePlaces(reading?.places)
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
