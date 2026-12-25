import type { SourceId, SourceList, SourceProgress, SourceTransfer } from './extension-source.js'

/** What a person can bring into Bridge from another program on this computer. */
export interface SourcesApi {
  /** Reads the folder of that program. */
  listSource(source: SourceId): Promise<SourceList>
  /** Brings the items with these keys, in place of Bridge's own; no others. */
  takeFromSource(source: SourceId, keys: string[]): Promise<SourceTransfer>
  onSourceProgress(cb: (progress: SourceProgress) => void): () => void
}
