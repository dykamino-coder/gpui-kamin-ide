// The plugin monitors of the workspace host.
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'
import type { MonitorEvent, MonitorInfo, MonitorLine, TabId } from './types'

export interface MonitorsApi {
  list(): Promise<MonitorInfo[]>
  log(id: string): Promise<MonitorLine[]>
  onEvent(listener: (event: MonitorEvent) => void): Dispose
}

export const monitorsApi = (host: ChannelPort): MonitorsApi => ({
  list: () => host.invoke<MonitorInfo[]>('monitors:list'),
  log: (id) => host.invoke<MonitorLine[]>('monitors:get-log', id),
  onEvent(listener) {
    const stops = [
      host.on('monitor:started', (monitor) =>
        listener({ type: 'started', monitor: monitor as Extract<MonitorEvent, { type: 'started' }>['monitor'] }),
      ),
      host.on('monitor:output', (payload) => {
        const { id, entry } = payload as { id: string; entry: MonitorLine }
        listener({ type: 'output', id, line: entry })
      }),
      host.on('monitor:status', (payload) =>
        listener({
          type: 'status',
          ...(payload as { id: string; status: MonitorInfo['status']; exitCode?: number | null }),
        }),
      ),
      host.on('monitor:stopped', (payload) => listener({ type: 'stopped', id: (payload as { id: string }).id })),
      host.on('monitor:error', (payload) =>
        listener({
          type: 'error',
          ...(payload as { tabId: TabId; pluginId: string; monitorName: string; error: string }),
        }),
      ),
    ]
    return () => {
      for (const stop of stops) stop()
    }
  },
})
