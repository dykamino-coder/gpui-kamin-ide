import { randomUUID } from 'node:crypto'
import { ADMIN_ENGINES } from '../engine/engines'
import { bridgeTransport, publicRoute, type NetworkTransport } from './transport'
import { probeAddress, sanitizeNetworkError } from './probe'
import {
  parseCustomAddress,
  type NetworkCustomSnapshot,
  type NetworkEndpoint,
  type NetworkGroup,
  type NetworkRoute,
  type NetworkRow,
  type NetworkSnapshot,
} from '../../shared/network-check'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.network.check')

export interface NetworkInventory {
  id: string
  name: string
  icon: NetworkGroup['icon']
  endpoints: readonly NetworkEndpoint[]
  transport: NetworkTransport
}

export async function networkInventory(): Promise<NetworkInventory[]> {
  return Promise.all(
    ADMIN_ENGINES.map(async (engine) => ({
      id: engine.id,
      name: engine.displayName,
      icon: engine.icon,
      endpoints: await engine.network.endpoints(),
      transport: await engine.network.transport(),
    })),
  )
}

function proxySummary(routes: NetworkRoute[]): NetworkRoute {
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

const idleSnapshot = (): NetworkSnapshot => ({
  id: null,
  running: false,
  startedAt: null,
  finishedAt: null,
  groups: [],
  currentProxy: proxySummary([]),
})

/** A process-wide run. Closing a browser or submitting twice does not fork it.
 * Inventory and effective settings are frozen for the duration of each run. */
export class NetworkCheck {
  private snapshot: NetworkSnapshot | null = null
  private pending: Promise<NetworkSnapshot> | null = null
  private custom: NetworkCustomSnapshot | null = null

  constructor(
    private readonly inventory = networkInventory,
    private readonly probe = probeAddress,
    private readonly concurrency = 6,
    private readonly deadlineMs = 40_000,
    private readonly serverTransport = bridgeTransport,
  ) {}

  private async prepare(): Promise<{ snapshot: NetworkSnapshot; inventory: NetworkInventory[] }> {
    const inventory = await this.inventory()
    const groups: NetworkGroup[] = inventory.map((group) => ({
      id: group.id,
      name: group.name,
      icon: group.icon,
      route: publicRoute(group.transport),
      rows: group.endpoints
        .filter((endpoint) => endpoint.actor === 'server')
        .map((endpoint, i) => ({
          ...endpoint,
          id: `${group.id}-${i}`,
          route: publicRoute(group.transport, endpoint.url ? new URL(endpoint.url) : undefined),
          state: 'idle',
          result: null,
        })),
    }))
    return {
      inventory,
      snapshot: {
        id: null,
        running: false,
        startedAt: null,
        finishedAt: null,
        groups,
        currentProxy: proxySummary([]),
      },
    }
  }

  async get(): Promise<NetworkSnapshot> {
    if (this.pending) return this.pending
    if (this.snapshot) {
      if (this.snapshot.running) return this.snapshot
      if (!this.snapshot.running) {
        const prepared = await this.prepare()
        const addresses = (snapshot: NetworkSnapshot) =>
          snapshot.groups.map((group) => [group.id, group.rows.map((row) => row.url)])
        if (JSON.stringify(addresses(prepared.snapshot)) !== JSON.stringify(addresses(this.snapshot)))
          this.snapshot = prepared.snapshot
      }
      // Results and their route summary belong to the same completed run.
      return this.snapshot
    }
    return (await this.prepare()).snapshot
  }

  start(): Promise<NetworkSnapshot> {
    if (this.pending) return this.pending
    if (this.snapshot?.running) return Promise.resolve(this.snapshot)
    this.pending = this.prepare()
      .then(({ snapshot, inventory }) => {
        snapshot.id = randomUUID()
        snapshot.running = true
        snapshot.startedAt = new Date().toISOString()
        for (const group of snapshot.groups) for (const row of group.rows) if (!row.notice) row.state = 'queued'
        this.snapshot = snapshot
        void this.run(
          snapshot,
          snapshot.groups.flatMap((group, i) =>
            group.rows
              .filter((row) => !row.notice)
              .map((row) => ({ row, group, transport: inventory[i]!.transport, groupRoute: true })),
          ),
        )
        return snapshot
      })
      .finally(() => {
        this.pending = null
      })
    return this.pending
  }

  /** The last custom-address run; it never replaces the full check's results. */
  getCustom(): NetworkCustomSnapshot {
    return this.custom ?? { ...idleSnapshot(), address: null }
  }

  /** Probe one admin-typed address once per route: each engine's effective
   *  transport and the server's own. One custom run at a time. */
  async startCustom(address: string): Promise<NetworkCustomSnapshot | { error: string }> {
    const parsed = parseCustomAddress(address)
    if ('error' in parsed) return parsed
    if (this.custom?.running) return this.custom
    const inventory = await this.inventory()
    const routes = [
      ...inventory.map((group) => ({ id: group.id, name: `${group.name} route`, transport: group.transport })),
      { id: 'bridge', name: 'Bridge server route', transport: this.serverTransport() },
    ]
    const url = new URL(parsed.url)
    const group: NetworkGroup = {
      id: 'custom',
      name: 'Custom address',
      icon: null,
      route: publicRoute(routes[0]!.transport, url),
      rows: routes.map((route) => ({
        id: `custom-${route.id}`,
        url: parsed.url,
        purpose: route.name,
        required: false,
        actor: 'server',
        method: 'GET',
        expectedStatuses: [],
        anyResponse: true,
        route: publicRoute(route.transport, url),
        state: 'queued',
        result: null,
      })),
    }
    const snapshot: NetworkCustomSnapshot = {
      ...idleSnapshot(),
      id: randomUUID(),
      running: true,
      startedAt: new Date().toISOString(),
      groups: [group],
      address: parsed.url,
    }
    this.custom = snapshot
    void this.run(
      snapshot,
      group.rows.map((row, i) => ({ row, group, transport: routes[i]!.transport, groupRoute: false })),
    )
    return snapshot
  }

  private async run(
    snapshot: NetworkSnapshot,
    work: { row: NetworkRow; group: NetworkGroup; transport: NetworkTransport; groupRoute: boolean }[],
  ): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(Object.assign(new Error('Run deadline exceeded'), { code: 'ETIMEDOUT' })),
      this.deadlineMs,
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
        Array.from({ length: Math.min(this.concurrency, work.length) }, async () => {
          while (next < work.length) {
            const { row, group, transport, groupRoute } = work[next++]!
            row.state = 'running'
            try {
              const actual = await materialize(transport)
              if (groupRoute) group.route = publicRoute(actual)
              row.route = publicRoute(actual, new URL(row.url))
              actualRoutes.set(row.id, row.route)
              snapshot.currentProxy = proxySummary([...actualRoutes.values()])
              row.result = await this.probe(row, actual, controller.signal)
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
}

export const networkCheck = new NetworkCheck()
