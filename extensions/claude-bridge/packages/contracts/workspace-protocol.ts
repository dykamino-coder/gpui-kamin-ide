// The browser carries existing BridgeHost frames; no alternate tool protocol.
/** Internal catch-up projection. Omit it to restore every tab after reconnect. */
export type DeliveryScope = { shown: string } | { receipts: string }

/** What a browser page sends its workspace host outside the page API: the arguments of each channel. */
export interface WorkspacePageSends {
  /** A host effect (a download, a confirmation) ended: its value, or why it failed. */
  'workspace:effect-result': [id: string, value: unknown, error?: string]
  /** The effect waits for the person (true) or not. */
  'workspace:effect-state': [id: string, waiting: boolean]
  'workspace:terminal-sync': [tabId: string]
  /** A full snapshot. Older pages send no argument. */
  'workspace:sync': [request?: WorkspaceSyncRequest]
  'workspace:file-panel': [state: import('./file-panel-state.js').FilePanelState]
}

/** `workspace:sync` as it is on the wire: the page names the request (the
 *  snapshot's bracket echoes `syncId`), and the browser transport adds the
 *  page's opaque file view before it encodes the frame. */
export interface WorkspaceSyncRequest {
  syncId?: number
  fileViewId?: string
}

/** The browser transport's addition to a sync: the same request, with its file view. */
export function withFileView(request: WorkspaceSyncRequest | undefined, fileViewId: string): [WorkspaceSyncRequest] {
  return [{ ...(request?.syncId === undefined ? {} : { syncId: request.syncId }), fileViewId }]
}

/** The fields of a received `workspace:sync`; a field of the wrong kind is
 *  dropped (an older page sends none). */
export function readWorkspaceSync(args: readonly unknown[]): WorkspaceSyncRequest {
  const request = args[0]
  if (!request || typeof request !== 'object') return {}
  const { syncId, fileViewId } = request as Record<string, unknown>
  return {
    ...(typeof syncId === 'number' && Number.isSafeInteger(syncId) && syncId > 0 ? { syncId } : {}),
    ...(typeof fileViewId === 'string' && fileViewId ? { fileViewId } : {}),
  }
}

export interface InvokeFrame {
  kind: 'invoke'
  id: number
  generation: string
  channel: string
  args: unknown[]
}

export interface SendFrame {
  kind: 'send'
  channel: string
  args: unknown[]
  /** Browser's opaque host logical file view; never authentication. */
  fileViewId?: string
}

export interface DiagnosticFrame {
  kind: 'invoke-diagnostic'
  id: number
  generation: string
  channel: string
  stage: string
}

export interface ReleaseFrame {
  kind: 'invoke-release'
  id: number
  generation: string
}

/** Internal environment-to-host control; not accepted from the socket parser. */
export interface HumanWaitFrame {
  kind: 'invoke-human-wait'
  id: number
  generation: string
  waiting: boolean
}
export type ClientFrame = InvokeFrame | SendFrame | DiagnosticFrame | ReleaseFrame | HumanWaitFrame
export type HostFrame = Record<string, unknown>

export function parseClientFrame(raw: string): ClientFrame {
  const frame: unknown = JSON.parse(raw)
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error('Invalid frame')
  const f = frame as Record<string, unknown>
  if (f.kind === 'invoke-release') {
    if (!Number.isSafeInteger(f.id) || (f.id as number) < 1 ||
      typeof f.generation !== 'string' || !f.generation || f.generation.length > 128) throw new Error('Invalid request identity')
    return f as unknown as ReleaseFrame
  }
  if (f.kind === 'invoke-diagnostic') {
    if (!['renderer-sent', 'renderer-received', 'renderer-duplicate', 'renderer-unknown',
      'renderer-other-document', 'renderer-ended', 'renderer-send-threw'].includes(String(f.stage)) ||
      !Number.isSafeInteger(f.id) || (f.id as number) < 0 ||
      typeof f.channel !== 'string' || f.channel.length > 256 ||
      typeof f.generation !== 'string' || f.generation.length > 256) throw new Error('Invalid diagnostic')
    return f as unknown as DiagnosticFrame
  }
  if (f.kind !== 'invoke' && f.kind !== 'send') throw new Error('Invalid frame kind')
  if (typeof f.channel !== 'string' || !f.channel || f.channel.length > 256) throw new Error('Invalid channel')
  if (!Array.isArray(f.args) || f.args.length > 32) throw new Error('Invalid arguments')
  if (f.kind === 'invoke' && (
    !Number.isSafeInteger(f.id) || (f.id as number) < 1 ||
    typeof f.generation !== 'string' || !f.generation || f.generation.length > 128
  )) throw new Error('Invalid request identity')
  return f as unknown as ClientFrame
}
