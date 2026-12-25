import { showToast } from '../signals/toasts'

/** Shows a folder of the person's computer, or says why it was not shown. */
export async function openFolder(bridge: { openFolder(path: string): unknown }, path: string): Promise<void> {
  try { await bridge.openFolder(path) } catch (error) {
    showToast({ type: 'error', title: 'The folder was not opened', message: error instanceof Error ? error.message : String(error) })
  }
}
