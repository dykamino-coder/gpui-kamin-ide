import { showToast } from '../signals/toasts'

/** Waits for a request that opens something outside the page (Explorer, the
 *  editor). When nothing opened, the person who clicked sees why. */
export async function openOutside(request: Promise<unknown>, title: string): Promise<void> {
  try { await request }
  catch (error) { showToast({ type: 'error', title, message: error instanceof Error ? error.message : String(error) }) }
}