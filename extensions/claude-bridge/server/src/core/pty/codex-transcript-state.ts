import { isEngineUsageLine } from '@kamin/bridge-contracts/engine-accounting'
import type { CodexTranscriptEntry } from '../codex/transcript'
import { projectsDir, transcriptPathOf } from '../conversation/native-paths'
import { offChain, visitLinesBackwards } from '../conversation/unified-log'

export function codexTranscriptPath(settingsDir: string, threadId: string, dir = projectsDir()): string {
  return transcriptPathOf(settingsDir, threadId, dir)
}

/** Resume the chain and the most recent token report independently. Codex
 * can resend that report on attachment, even after a later system notice. */
export function transcriptTail(file: string) {
  const tail: { parent: string | null; usage?: string } = { parent: null }
  visitLinesBackwards(file, (line) => {
    if (!line || (tail.parent && !line.includes('api_usage'))) return false
    try {
      const entry = JSON.parse(line) as CodexTranscriptEntry
      if (typeof entry.uuid !== 'string' || !entry.uuid) return false
      if (!offChain(entry)) tail.parent ??= entry.uuid
      if (entry.engine === 'codex' && isEngineUsageLine(entry)) tail.usage ??= entry.uuid
    } catch {
      /* torn line */
    }
    return !!tail.parent && !!tail.usage
  })
  return tail
}

/** Stop at the first turn in the tail instead of loading the entire log on resume. */
export function transcriptHasTurns(file: string): boolean {
  let found = false
  visitLinesBackwards(file, (line) => {
    if (!line.trim()) return false
    try {
      const { type } = JSON.parse(line)
      found = type === 'user' || type === 'assistant'
    } catch {
      found = true // A damaged record is not proof that the chat is empty.
    }
    return found
  })
  return found
}
