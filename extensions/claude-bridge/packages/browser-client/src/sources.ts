// What a person can bring into Bridge from another program on the host's computer.
import type { SourceId, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'

export interface SourcesApi {
  /** Reads the folder of that program; nothing is brought. */
  list(source: SourceId): Promise<SourceList>
  /** Brings the items with these keys, in place of Bridge's own; no others. */
  take(source: SourceId, keys: string[]): Promise<SourceTransfer>
  onProgress(listener: (progress: SourceProgress) => void): Dispose
}

export const sourcesApi = (host: ChannelPort): SourcesApi => ({
  list: (source) => host.invoke<SourceList>('sources:list', source),
  take: (source, keys) => host.invoke<SourceTransfer>('sources:take', source, keys),
  onProgress: (listener) => host.on('sources:progress', (progress) => listener(progress as SourceProgress)),
})
