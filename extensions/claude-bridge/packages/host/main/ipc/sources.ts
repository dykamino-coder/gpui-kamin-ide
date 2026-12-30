import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { SourceId, SourceProgress, SourceSelection, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import { pluginStateChanged } from '../plugins/plugin-state'
import { inWords } from '../sources/failure'
import { giveUp, offerFrom, putOff } from '../sources/offer'
import { foundSources, listSource, takeFromSource } from '../sources/transfer'

export interface SourcesHost {
  /** What was brought works at once, in the chats that are open too. */
  reload: () => Promise<void>
  /** Bridge was not used on this computer before. */
  firstUse?: boolean
  /** Tells every page, and whoever else shows it, how far a transfer is. */
  tell: (at: SourceProgress) => void
}

/** A transfer belongs to the program: no page has to live as long as it, and there is one at a time. */
export function registerSourcesIPC({ reload, firstUse, tell }: SourcesHost): void {
  let running: SourceProgress | undefined
  const receipts = new Map<SourceId, SourceProgress>()
  /** Being put off just now: another page does not ask again. */
  const leaving: SourceId[] = []
  const now = (source: SourceId) => running?.source === source ? { running } : {}

  async function take(source: SourceId, keys: string[], selection: SourceSelection): Promise<SourceTransfer> {
    if (!selection?.operation || !selection.revisions) throw new Error('Refresh the source and choose the items again.')
    if (running) throw new Error('Things are being brought already. Wait until that has ended.')
    let last: SourceProgress = { source, done: 0, total: keys.length, name: '' }
    const at = (progress: SourceProgress) => { running = last = { ...progress, operation: selection.operation }; tell(last) }
    at(last)
    let end: Pick<SourceProgress, 'result' | 'error'> = {}
    try {
      const result = await takeFromSource(source, keys, at, selection.revisions)
      end = { result }
      return result
    } catch (error) {
      const said = inWords(error)
      end = { error: said.message }
      throw said
    } finally {
      running = undefined
      const receipt = { ...last, ...end, name: '' }
      receipts.set(source, receipt)
      tell(receipt)
      pluginStateChanged('changed')
      void reload()
    }
  }

  ipcMain.handle('sources:found', () => foundSources())
  ipcMain.handle('sources:list', async (_event: IpcMainInvokeEvent, source: SourceId) => {
    const before = receipts.get(source)
    let list = await listSource(source)
    const receipt = receipts.get(source)
    // If a transfer ended during the scan, only a new scan describes its receipt.
    if (before !== receipt) list = await listSource(source)
    return { ...list, ...now(source), receipt }
  })
  ipcMain.handle('sources:offer', async (_event: IpcMainInvokeEvent, source: SourceId) =>
    running?.source === source || leaving.includes(source) ? { left: 0, ...now(source) } : offerFrom(source, firstUse))
  ipcMain.handle('sources:put-off', async (_event: IpcMainInvokeEvent, source: SourceId) => {
    leaving.push(source)
    try { await putOff(source) } finally { leaving.splice(leaving.indexOf(source), 1) }
  })
  ipcMain.handle('sources:leave', async (_event: IpcMainInvokeEvent, source: SourceId, keys: string[]) => {
    try { await giveUp(source, keys) } catch (error) { throw inWords(error) }
    void reload()
  })
  ipcMain.handle('sources:take', (_event: IpcMainInvokeEvent, source: SourceId, keys: string[], selection: SourceSelection) => take(source, keys, selection))
}
