// One bounded network run: rows probed with a concurrency limit under a single
// deadline, each through its route's transport (opened once per run).
import { publicRoute, type NetworkTransport } from './transport'
import { probeAddress, sanitizeNetworkError } from './probe'
import type { NetworkGroup, NetworkRoute, NetworkRow, NetworkSnapshot } from '../../shared/network-check'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.network.check')

export interface NetworkWork {
  row: NetworkRow
  group: NetworkGroup
  transport: NetworkTransport
  /** The full check shows each engine group's route; a custom group has one per row. */
  groupRoute: boolean
}

export function proxySummary(routes: NetworkRoute[]): NetworkRoute {
  const enabled = routes.filter((route) => route.applies)
  return {
    enabled: enabled.length > 0,
    address: enabled.length ? [...new Set(enabled.map((route) => route.address))].join(', ') : null,
    source: enabled.length ? [...new Set(enabled.map((route) => route.source))].join('; ') : 'None',
    applies: enabled.length > 0,
    tlsVerify: routes.every((route) => route.tlsVerify),
    mixed: enabled.length > 0 && enabled.length < routes.length,
  }
}

export async function runNetworkWork(
  snapshot: NetworkSnapshot,
  work: NetworkWork[],
  probe: typeof probeAddress,
  concurrency: number,
  deadlineMs: number,
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Run deadline exceeded'), { code: 'ETIMEDOUT' })),
    deadlineMs,
  )
  const opened = new Map<NetworkTransport, Promise<NetworkTransport>>()
  const cleanup: (() => Promise<void>)[] = []
  const actualRoutes = new Map<string, NetworkRoute>()
  const materialize = (transport: NetworkTransport): Promise<NetworkTransport> => {
    let pending = opened.get(transport)
    if (!pending) {
      pending = (async () => {
        if (!transport.open) return transport
        if (controller.signal.aborted) throw controller.signal.reason
        const work = transport.open().then(async (handle) => {
          if (controller.signal.aborted) {
            await handle.close()
            throw controller.signal.reason
          }
          cleanup.push(handle.close)
          return handle.transport
        })
        return new Promise<NetworkTransport>((resolve, reject) => {
          const abort = () => reject(controller.signal.reason)
          controller.signal.addEventListener('abort', abort, { once: true })
          work.then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abort))
        })
      })()
      opened.set(transport, pending)
    }
    return pending
  }
  let next = 0
  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, work.length) }, async () => {
        while (next < work.length) {
          const { row, group, transport, groupRoute } = work[next++]!
          row.state = 'running'
          try {
            const actual = await materialize(transport)
            if (groupRoute) group.route = publicRoute(actual)
            row.route = publicRoute(actual, new URL(row.url))
            actualRoutes.set(row.id, row.route)
            snapshot.currentProxy = proxySummary([...actualRoutes.values()])
            row.result = await probe(row, actual, controller.signal)
          } catch (error) {
            row.result = {
              reachable: false,
              stage: 'Configuration',
              code: controller.signal.aborted ? 'ETIMEDOUT' : 'CHECK_FAILED',
              error: controller.signal.aborted
                ? 'Run deadline exceeded'
                : sanitizeNetworkError(
                    `Unable to prepare the CLI network environment: ${(error as Error)?.message || 'Unknown configuration error'}`,
                    transport.proxy,
                  ),
              status: null,
              elapsedMs: 0,
              checkedAt: new Date().toISOString(),
              dns: 'Not checked',
              tcp: false,
              tls: null,
              certificate: null,
            }
          }
          row.state = 'done'
        }
      }),
    )
  } finally {
    clearTimeout(timer)
    await Promise.allSettled(cleanup.map((close) => close()))
    snapshot.currentProxy = proxySummary([...actualRoutes.values()])
    snapshot.running = false
    snapshot.finishedAt = new Date().toISOString()
  }
}
