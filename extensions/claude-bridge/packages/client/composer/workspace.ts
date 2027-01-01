import type { DraftChoices } from './draft-entry.js'
import { WorkspaceDraftClient } from './draft-client.js'
import type { WorkspaceDraft, WorkspaceDraftState, WorkspaceDraftWireReply, WorkspaceDraftWireState } from './draft.js'
import { wholeDraft, type ShownMessage } from './whole-draft.js'

/** A connected workspace (the browser SDK or a KaminIDE page port). */
export interface DraftTransport {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (...args: unknown[]) => void): () => void
  onConnectionState?(listener: (state: string) => void): () => void
  onDisconnect?(listener: () => void): () => void
}

export interface DraftEvents {
  choices?: DraftChoices | undefined
  changed?(): void
  /** `folders`: the full paths the text names. */
  notice?(tab: string, text: string, selection?: { engine: string; model: string }, folders?: string[]): void
  /** The host's draft of the tab, before the input shows it. */
  state?(tab: string, state: WorkspaceDraftWireState): void
  retained?(tabs: ReadonlySet<string>): void
}

export interface WorkspaceDrafts {
  client: WorkspaceDraftClient
  whole(tab: string, message: ShownMessage): Promise<WorkspaceDraft | undefined>
  dispose(): void
}

/** One binding per workspace. Reads resume on reconnect, writes never replay. */
export function connectWorkspaceDrafts(port: DraftTransport, events: DraftEvents = {}): WorkspaceDrafts {
  const client = new WorkspaceDraftClient({
    get: id => port.invoke('workspace:draft:get', id) as Promise<WorkspaceDraftState>,
    update: (id, base, value, over) => port.invoke('workspace:draft:update', id, base, value, ...over === undefined ? [] : [over]) as Promise<WorkspaceDraftWireReply>,
  }, events.changed, events.choices)
  const stops = [
    port.on('workspace:draft:state', (id, state) => {
      if (typeof id !== 'string' || !state || typeof state !== 'object') return
      events.state?.(id, state as WorkspaceDraftWireState)
      client.observe(id, state as WorkspaceDraftWireState)
    }),
    port.on('workspace:draft:notice', (id, text, selection, folders) => {
      if (typeof id !== 'string' || typeof text !== 'string') return
      const pick = selection as { engine?: unknown; model?: unknown } | undefined
      if (typeof pick?.engine === 'string' && typeof pick.model === 'string')
        events.notice?.(id, text, { engine: pick.engine, model: pick.model }, ...(Array.isArray(folders) ? [folders.map(String)] : []))
      else events.notice?.(id, text)
    }),
    port.on('tab:list-changed', list => {
      if (!Array.isArray(list) || !list.every(tab => typeof tab?.id === 'string')) return
      const keep = client.retain(list.map(tab => tab.id))
      events.retained?.(keep)
    }),
  ]
  if (port.onConnectionState) {
    stops.push(port.onConnectionState(state => {
      if (state === 'connected') client.refresh()
      else if (state !== 'connecting') client.disconnected()
    }))
  } else {
    stops.push(port.on('bridge:reconnected', () => client.refresh()))
    if (port.onDisconnect) stops.push(port.onDisconnect(() => client.disconnected()))
  }
  const source = {
    submissionDraft: (id: string, message: string) =>
      port.invoke('submission:draft', id, message) as Promise<WorkspaceDraft | null>,
  }
  return {
    client,
    whole: (tab, message) => wholeDraft(source, tab, message),
    dispose() {
      for (const stop of stops.splice(0)) stop()
      client.dispose()
    },
  }
}
