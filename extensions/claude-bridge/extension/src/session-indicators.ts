import * as kaminide from 'kaminide'

interface Indicators {
  bridgeStatus?: string
  /** Why the chat has a problem, in the words of its card; empty without one. */
  bridgeProblem?: string
  bridgeWorking?: boolean
  /** The chat needs a response even while it is on screen. */
  bridgeAsks?: boolean
}
const KEYS = ['bridgeStatus', 'bridgeProblem', 'bridgeWorking', 'bridgeAsks'] as const

/** It is read in a tooltip. */
const LONGEST_PROBLEM = 300

interface Row {
  owner: string
  hookDriven: boolean
  working?: boolean
  asks?: boolean
  last: Indicators
  pending?: Indicators
}

/** Each native metadata patch broadcasts the entire session list. Merge synchronous
 * status and activity events, without delaying a change until the next frame. */
export class SessionIndicators {
  private readonly rows = new Map<string, Row>()

  constructor(private readonly owners: ReadonlyMap<string, string>) {}

  private row(tabId: string): Row | undefined {
    const owner = this.owners.get(tabId)
    if (!owner) return undefined
    const existing = this.rows.get(tabId)
    if (existing?.owner === owner) return existing
    const row = { owner, hookDriven: false, last: {} }
    this.rows.set(tabId, row)
    return row
  }

  status(tabId: string, status: string, error?: string): void {
    const row = this.row(tabId)
    if (!row) return
    if ((row.pending?.bridgeStatus ?? row.last.bridgeStatus) !== status) this.patch(tabId, row).bridgeStatus = status
    this.showActivity(tabId, row)
    const problem = status === 'error' ? (error ?? '').slice(0, LONGEST_PROBLEM) : ''
    if ((row.pending?.bridgeProblem ?? row.last.bridgeProblem ?? '') !== problem) this.patch(tabId, row).bridgeProblem = problem
  }

  activity(tabId: string, working: boolean, hookDriven: boolean): void {
    const row = this.row(tabId)
    if (!row || (row.hookDriven && !hookDriven)) return
    // Once the CLI sends lifecycle events, ignore spinner fluctuations.
    if (hookDriven) row.hookDriven = true
    row.working = working
    this.showActivity(tabId, row)
  }

  asking(tabId: string, asks: boolean): void {
    const row = this.row(tabId)
    if (!row) return
    row.asks = asks
    this.showActivity(tabId, row)
  }

  // The shell times the working flag. Keep the two inputs independent so
  // resolving a card can resume the clock without a new lifecycle frame.
  private showActivity(tabId: string, row: Row): void {
    const status = row.pending?.bridgeStatus ?? row.last.bridgeStatus
    const live = !status || status === 'connected'
    const asks = live && !!row.asks
    const working = live && !asks && !!row.working
    if ((row.pending?.bridgeAsks ?? row.last.bridgeAsks ?? false) !== asks)
      this.patch(tabId, row).bridgeAsks = asks
    if (row.working !== undefined && (row.pending?.bridgeWorking ?? row.last.bridgeWorking) !== working)
      this.patch(tabId, row).bridgeWorking = working
  }

  private patch(tabId: string, row: Row): Indicators {
    if (row.pending) return row.pending
    const patch: Indicators = {}
    row.pending = patch
    queueMicrotask(() => {
      if (this.rows.get(tabId) !== row || this.owners.get(tabId) !== row.owner) return
      row.pending = undefined
      for (const key of KEYS) if (patch[key] === row.last[key]) delete patch[key]
      if (!Object.keys(patch).length) return
      Object.assign(row.last, patch)
      void kaminide.sessions.updateSession(row.owner, { metadata: { ...patch } }).catch(error => {
        // Permit a repeated event to retry a failed write.
        for (const key of KEYS) if (row.last[key] === patch[key]) delete row.last[key]
        console.warn('[sessions] Could not update session indicators', error)
      })
    })
    return patch
  }

  forget(tabId: string, closed: boolean): void {
    const row = this.rows.get(tabId)
    this.rows.delete(tabId)
    // onTabClosing runs before disconnect, so the final status event will
    // have no owner. A conversation reassigned to another tab stays live.
    if (!closed || !row || (row.last.bridgeStatus === 'disconnected' && !row.last.bridgeWorking && !row.last.bridgeAsks)) return
    if (!kaminide.sessions.all.some(session => session.id === row.owner)) return
    void kaminide.sessions.updateSession(row.owner, {
      metadata: { bridgeStatus: 'disconnected', bridgeWorking: false, ...(row.last.bridgeProblem ? { bridgeProblem: '' } : {}), ...(row.last.bridgeAsks ? { bridgeAsks: false } : {}) },
    }).catch(error => console.warn('[sessions] Could not reset closed session indicators', error))
  }

  dispose(): void { this.rows.clear() }
}
