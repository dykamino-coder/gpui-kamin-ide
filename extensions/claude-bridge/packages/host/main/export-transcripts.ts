// Export every transcript of the token into `dir`, one .jsonl per conversation.
// The ranges, sizes and checks are the library's (exportTranscripts); here
// each transcript's bytes go to a TranscriptFile, which keeps the previous
// copy whenever a transcript fails.
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { BridgeHttp, exportTranscripts as exportFrom, type TranscriptProgress } from '@kamin/bridge-client/host'
import { TranscriptFile } from '@kamin/bridge-client/node'
import { errorText } from '@kamin/bridge-contracts/error-text'

export async function exportTranscripts(serverUrl: string, token: string, dir: string, report: (p: TranscriptProgress) => void) {
  const base = serverUrl.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/+$/, '')
  const http = new BridgeHttp(base, token, { pinned: true, maxBytes: 8 * 1024 * 1024 })
  const result = await exportFrom(http, token, async (state, ranges) => {
    const file = new TranscriptFile(path.join(dir, state.conversationId + '.jsonl'))
    try {
      await pipeline(ranges, file.stream)
      return file.finish(state.size)
    } catch (error) {
      return file.finish(state.size, errorText(error))
    }
  }, report)
  return result.count === undefined ? result : { ...result, dir }
}