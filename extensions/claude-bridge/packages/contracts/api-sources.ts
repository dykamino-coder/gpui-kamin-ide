import type { SourceId, SourceInfo, SourceList, SourceOffer, SourceProgress, SourceTransfer } from './extension-source.js'

/** What a person can bring into Bridge from another program on this computer. */
export interface SourcesApi {
  /** The programs found on this computer. */
  getSources(): Promise<SourceInfo[]>
  /** Reads the folder of that program. */
  listSource(source: SourceId): Promise<SourceList>
  /** Brings the items with these keys, in place of Bridge's own; no others. */
  takeFromSource(source: SourceId, keys: string[], selection: import('./extension-source.js').SourceSelection): Promise<SourceTransfer>
  /** Gives up items whose transfer failed: they are no longer missed. */
  leaveInSource(source: SourceId, keys: string[]): Promise<void>
  /** Reads the folder of that program until the person has decided once. */
  getSourceOffer(source: SourceId): Promise<SourceOffer>
  putOffSource(source: SourceId): Promise<void>
  onSourceProgress(cb: (progress: SourceProgress) => void): () => void
}
