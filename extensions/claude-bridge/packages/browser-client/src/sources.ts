// What a person can bring into Bridge from another program on the host's computer.
import type { SourceId, SourceInfo, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'

export interface SourcesApi {
  found(): Promise<SourceInfo[]>
  /** Reads the folder of that program. */
  list(source: SourceId): Promise<SourceList>
  /** Brings these items, in place of Bridge's own. */
  take(source: SourceId, keys: string[]): Promise<SourceTransfer>
  /** Gives up items that failed. */
  leave(source: SourceId, keys: string[]): Promise<void>
  onProgress(listener: (progress: SourceProgress) => void): Dispose
}

export const sourcesApi = (host: ChannelPort): SourcesApi => ({
  found: () => host.invoke<SourceInfo[]>('sources:found'),
  list: (source) => host.invoke<SourceList>('sources:list', source),
  take: (source, keys) => host.invoke<SourceTransfer>('sources:take', source, keys),
  leave: (source, keys) => host.invoke<void>('sources:leave', source, keys),
  onProgress: (listener) => host.on('sources:progress', (progress) => listener(progress as SourceProgress)),
})
