// What a diagnostic report says about a tab's transcript: the rows it holds and
// the ones it refused.
import { diagnosticRow, TranscriptDiagnostics } from '@kamin/bridge-client/transcript'
import { getJsonlEntries, jsonlSeenUuidsByTab } from './jsonl-store'
import { isStub } from '@kamin/bridge-client/chat-view'

export const transcriptDrops = new TranscriptDiagnostics()

/** The parent chain and visibility flags let a report explain a blank chat. */
export function collectSessionDiag(tabId: string) {
  const entries = getJsonlEntries(tabId)
  return {
    ts: new Date().toISOString(),
    tabId,
    storeCount: entries.length,
    seenUuids: jsonlSeenUuidsByTab.value.get(tabId)?.size ?? 0,
    store: entries.map(e => ({
      ...diagnosticRow(e),
      parentUuid: e.parentUuid ?? null,
      isSidechain: e.isSidechain ?? false,
      isMeta: e.isMeta ?? false,
      subtype: e.subtype,
      streaming: isStub(e),
    })),
    drops: transcriptDrops.snapshot(tabId),
  }
}
