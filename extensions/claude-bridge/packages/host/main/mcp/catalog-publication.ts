// Telling the page and the chats that the connectors changed.
//
// Some 20 places report a change, and every report carries the full list. At
// startup, or while a broken connector keeps failing, they come in bursts that
// kept the page's thread busy. One report is sent per interval, with the state
// as it is then.
import type { CatalogLookup, readCatalogs } from './folder-catalog'

const NOTIFY_MIN_INTERVAL_MS = 200

interface Source {
  /** Sends the list of connectors to the page; false when the page is gone. */
  showServers(): boolean
  /** Identity by content of what the chats are offered: the same number of tools with another schema is a change. */
  catalogs(): ReturnType<typeof readCatalogs>
  /** A connector is connecting: its kept tools are out of the catalog until it is up. */
  connecting(): boolean
  /** Hands the catalog to the chats; undefined while nobody listens. */
  offer(): ((lookup: CatalogLookup) => void) | null
}

export class CatalogPublication {
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastAt = 0
  private disposed = false
  private readonly listeners = new Set<() => void>()
  /** The catalog the chats were given last. */
  private offered = ''

  constructor(private readonly source: Source) {}

  /** Hears every report of a change, whether or not a page is open. */
  readonly onDidChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Something about the connectors changed. */
  readonly notifyChanged = (): void => {
    // The report already scheduled will carry the latest state.
    if (this.disposed || this.timer) return
    const wait = Math.max(0, NOTIFY_MIN_INTERVAL_MS - (Date.now() - this.lastAt))
    this.timer = setTimeout(() => {
      this.timer = null
      this.lastAt = Date.now()
      for (const listener of this.listeners) listener()
      if (this.source.showServers()) this.offerChanged()
    }, wait)
  }

  /** Offers the catalog now (a connect, a switch, a list the connector changed). */
  readonly offerNow = (): void => {
    this.publish(true)
  }

  /** A change without a call of its own: a removed connector, a re-scan, kept
   *  tools. A catalog in the middle of a connect would take a tool away from
   *  the CLI during the very call that starts it; the end of the connect
   *  publishes what has gathered. */
  private offerChanged(): void {
    if (!this.source.connecting()) this.publish(false)
  }

  private publish(force: boolean): void {
    const offer = this.disposed ? null : this.source.offer()
    if (!offer) return
    const { key, lookup } = this.source.catalogs()
    if (!force && key === this.offered) return
    this.offered = key
    offer(lookup)
  }

  dispose(): void {
    this.disposed = true
    this.listeners.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
