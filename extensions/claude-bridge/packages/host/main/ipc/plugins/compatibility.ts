import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { CompatibilityAsk } from '@kamin/bridge-contracts/plugin-compatibility'
import { livePages } from '../../live-pages'
import { CompatibilityReports, type CompatibilitySources } from '../../plugins/compatibility-report'
import { listPendingHookApprovals } from '../../sync/hook-approvals'

let reports: CompatibilityReports | undefined

export function registerCompatibilityIPC(sources: Pick<CompatibilitySources, 'config' | 'servers'>): void {
  reports?.dispose() // a host started again answers with its own sources
  const current = reports = new CompatibilityReports({
    ...sources,
    waiting: () => listPendingHookApprovals(true),
    announce: () => { for (const page of livePages()) emitPageEvent(page, 'plugins:compatibility-changed') },
  })
  ipcMain.handle('plugins:compatibility', (_event: IpcMainInvokeEvent, ask: CompatibilityAsk) => current.ask(ask))
}