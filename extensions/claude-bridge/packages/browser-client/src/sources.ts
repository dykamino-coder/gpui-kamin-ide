// What a person can bring into Bridge from another program on the host's computer.
import type { SourceId, SourceInfo, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'

export interface SourcesApi {
  /** The programs found on that computer. */
  found(): Promise<SourceInfo[]>
  /** Reads the folder of that program; nothing is brought. */
  list(source: SourceId): Promise<SourceList>
  /** Brings the items with these keys, in place of Bridge's own; no others. */
  take(source: SourceId, keys: string[]): Promise<SourceTransfer>
  /** Gives up items whose transfer failed: a chosen hook that is missing stops the tools until then. */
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
