import { showToast } from '../signals/toasts'
import { isBrowserHost } from './webview-api'

/** What went wrong with the pins and the order this page keeps. Only in the browser are
 *  they the person's: the program keeps its own, and nothing of them is at stake there. */
export function tellOfPins(title: string, reason: string): void {
  if (isBrowserHost()) showToast({ type: 'error', title, message: reason })
  else console.warn(`[bridge] ${title}: ${reason}`)
}
