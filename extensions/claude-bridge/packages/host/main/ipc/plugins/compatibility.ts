import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { CompatibilityAsk, CompatibilityState } from '@kamin/bridge-contracts/plugin-compatibility'
import { extensionsTouched } from '../../extensions/changes'
import { catalogRows } from '../catalog-read'
import { installedPluginRows } from '../../plugins/installed'
import { pluginManifestObjectAsync } from '../../plugins/manifest-file'
import { pluginIcon } from '../../catalog-icons/registry'
import { livePages } from '../../live-pages'
import { CompatibilityReports, type CompatibilitySources } from '../../plugins/compatibility-report'
import { listPendingHookApprovals } from '../../sync/hook-approvals'

let reports: CompatibilityReports | undefined

export function registerCompatibilityIPC(sources: Pick<CompatibilitySources, 'config' | 'servers'>): void {
  reports?.dispose() // a host started again answers with its own sources
  const current = reports = new CompatibilityReports({
    ...sources,
    localIcons: async report => {
      const installed = installedPluginRows()
      await catalogRows(report.plugins, async plugin => {
        const dir = installed[plugin.id]?.[0]?.installPath
        plugin.iconKey = dir ? await pluginIcon(dir, (await pluginManifestObjectAsync(dir))?.icon) : undefined
      })
    },
    waiting: () => listPendingHookApprovals(true),
    announce: () => {
      for (const page of livePages()) emitPageEvent(page, 'plugins:compatibility-changed')
      extensionsTouched()
    },
  })
  ipcMain.handle('plugins:compatibility', (_event: IpcMainInvokeEvent, ask: CompatibilityAsk) => current.ask(ask))
}

/** The report for the host's own use. One that is only being read for the first time is waited for. */
export async function compatibilityReport(ask: CompatibilityAsk): Promise<Pick<CompatibilityState, 'report' | 'error'>> {
  if (!reports) return { report: null, error: null }
  const { version: _shown, ...anew } = ask
  let answer = await reports.ask(anew)
  if ('reading' in answer) answer = await reports.ask({ ...anew, read: 'settled' })
  return 'state' in answer ? answer.state : { report: null, error: null }
}
