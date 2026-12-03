import { randomUUID } from 'node:crypto'
import { ADMIN_ENGINES } from '../engine/engines'
import { publicRoute, type NetworkTransport } from './transport'
import { probeAddress } from './probe'
import type { NetworkGroup, NetworkRoute, NetworkSnapshot } from '../../shared/network-check'

export interface NetworkInventory {
  id: string
  name: string
  icon: NetworkGroup['icon']
  endpoints: readonly { url: string; purpose: string; required: boolean }[]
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

function proxySummary(inventory: NetworkInventory[]): NetworkRoute {
  const routes = inventory.map((group) => publicRoute(group.transport))
  const enabled = routes.filter((route) => route.enabled)
  return {
    enabled: enabled.length > 0,
    address: enabled.length ? [...new Set(enabled.map((route) => route.address))].join(', ') : null,
    source: enabled.length ? [...new Set(enabled.map((route) => route.source))].join('; ') : 'None',
    applies: enabled.length > 0,
    tlsVerify: routes.every((route) => route.tlsVerify),
  }
}

/** A process-wide run. Closing a browser or submitting twice does not fork it.
 * Inventory and effective settings are frozen for the duration of each run. */
export class NetworkCheck {
  private snapshot: NetworkSnapshot | null = null
  private pending: Promise<NetworkSnapshot> | null = null

  constructor(
    private readonly inventory = networkInventory,
    private readonly probe = probeAddress,
    private readonly concurrency = 6,
    private readonly deadlineMs = 40_000,
    private readonly currentProxy?: () => NetworkRoute,
  ) {}

  private async prepare(): Promise<{ snapshot: NetworkSnapshot; inventory: NetworkInventory[] }> {
    const inventory = await this.inventory()
    const groups: NetworkGroup[] = inventory.map((group) => ({
      id: group.id,
      name: group.name,
      icon: group.icon,
      route: publicRoute(group.transport),
      rows: group.endpoints.map((endpoint, i) => ({
        ...endpoint,
        id: `${group.id}-${i}`,
        route: publicRoute(group.transport, new URL(endpoint.url)),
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
        currentProxy: this.currentProxy?.() ?? proxySummary(inventory),
      },
    }
  }

  async get(): Promise<NetworkSnapshot> {
    if (this.pending) return this.pending
    if (this.snapshot) {
      if (!this.snapshot.running) {
        const prepared = await this.prepare()
        const addresses = (snapshot: NetworkSnapshot) =>
          snapshot.groups.map((group) => [group.id, group.rows.map((row) => row.url)])
        if (JSON.stringify(addresses(prepared.snapshot)) !== JSON.stringify(addresses(this.snapshot)))
          this.snapshot = prepared.snapshot
      }
      // Proxy settings may change between runs; show the current route while
      // retaining the route actually used beside each historical result.
      this.snapshot.currentProxy = this.currentProxy?.() ?? proxySummary(await this.inventory())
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
        for (const group of snapshot.groups) for (const row of group.rows) row.state = 'queued'
        this.snapshot = snapshot
        void this.run(snapshot, inventory)
        return snapshot
      })
      .finally(() => {
        this.pending = null
      })
    return this.pending
  }

  private async run(snapshot: NetworkSnapshot, inventory: NetworkInventory[]): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(Object.assign(new Error('Run deadline exceeded'), { code: 'ETIMEDOUT' })),
      this.deadlineMs,
    )
    const work = snapshot.groups.flatMap((group, i) =>
      group.rows.map((row) => ({ row, transport: inventory[i]!.transport })),
    )
    let next = 0
    try {
      await Promise.all(
        Array.from({ length: Math.min(this.concurrency, work.length) }, async () => {
          while (next < work.length) {
            const { row, transport } = work[next++]!
            row.state = 'running'
            try {
              row.result = await this.probe(row.url, transport, controller.signal)
            } catch {
              row.result = {
                reachable: false,
                stage: 'DNS',
                code: 'CHECK_FAILED',
                error: 'Network check failed',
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
      snapshot.running = false
      snapshot.finishedAt = new Date().toISOString()
    }
  }
}

export const networkCheck = new NetworkCheck()
