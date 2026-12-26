import { showToast } from '../signals/toasts'
import { errorText, ownErrors } from './own-errors'

/** Waits for a request that opens something outside the page (Explorer, the
 *  editor; asked through `ownErrors`). When nothing opened, the person who clicked
 *  sees why. */
export async function openOutside(request: Promise<unknown>, title: string): Promise<void> {
  try { await request }
  catch (error) { showToast({ type: 'error', title, message: errorText(error) }) }
}
/** Shows a folder of the person's computer. */
export function openFolder(bridge: { openFolder(path: string): Promise<void> }, path: string): Promise<void> {
  return openOutside(ownErrors(bridge).openFolder(path), 'The folder was not opened')
}
