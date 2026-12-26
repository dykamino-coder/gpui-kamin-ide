import { tabActivity, tabWaiting } from '../signals/ui'

/** An idle CLI held by a panel it opened (`/cost` and the like): the program
 *  waits for a key and no turn runs. */
export function cliPanelHeld(tabId: string): boolean {
  return tabWaiting.value.get(tabId) === true && tabActivity.value.get(tabId)?.isWorking !== true
}
