import type { ClientFrame, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
export type { ClientFrame, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

export interface ClientView {
  offerExport?: import('./export-stream.js').OfferExport
  /** Returns false after close or when the transport's bounded buffer is full. */
  postMessage(frame: HostFrame): Promise<boolean>
}

export interface HostAttachment {
  /** Unsupported channels must reject explicitly, never resolve null success. */
  receive(frame: ClientFrame): Promise<void>
  dispose(): void
}

/** One runtime per workspace; each socket gets a separately owned view. */
export interface WorkspaceBackend {
  attach(view: ClientView): HostAttachment
}
