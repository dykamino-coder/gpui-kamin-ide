// The connection state of a chat tab: what it is now, the order of its
// publications, and how the views see it.
import type { ConnectionState } from '@kamin/bridge-contracts/types'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { newId } from '../session/util.js'
import { toRendererConnectionState, type ExtendedConnectionState as HostConnectionState } from './connection-state.js'
import type { TabView } from './session-tab-ports.js'

/** This tab's connection state; the transport failure is an allowlisted label. */
export type ExtendedConnectionState = HostConnectionState<NonNullable<ConnectionState['transportFailure']>>

// The host's generation (ports.generation) orders tabs across process
// respawns; a local sequence orders replacement tabs created inside one
// healthy process without depending on wall-clock time.
let lastSequence = 0

export class TabConnection {
  state: ExtendedConnectionState = { status: 'disconnected' }
  private readonly authority = newId()
  private readonly sequence = ++lastSequence
  /** Orders every publication of this tab across async socket callbacks. */
  private revision = 0

  constructor(
    readonly generation: number,
    private readonly tab: {
      id: string
      view: TabView
      /** The hook upload of the session start failed. */
      uploadFailed(): boolean
      uploadNotice?(): string | undefined
      status(status: ConnectionState['status']): void
    },
  ) {}

  get authenticated(): boolean {
    return this.state.status === 'authenticated'
  }

  become(state: ExtendedConnectionState): void {
    this.state = state
    this.revision++
  }

  /** The state is the same, but what the views read with it changed. */
  changed(): void {
    this.revision++
    this.publishState()
  }

  /** What the views get; an authenticated tab is a connected one to them. */
  shown(): ConnectionState {
    return <ConnectionState>toRendererConnectionState(this.state, this.authority, this.generation, this.sequence,
      this.revision, this.tab.uploadFailed(), this.tab.uploadNotice?.())
  }

  publishState(): void {
    const state = this.shown()
    emitPageEvent(this.tab.view.webContents, 'connection-state-changed', this.tab.id, state)
    this.tab.status(state.status)
  }
}
