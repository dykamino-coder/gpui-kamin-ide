import { stat } from 'node:fs/promises'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { CodexTranscriptEntry } from './transcript'
import { CodexConsoleRenderer } from './console-render'
import {
  formatSwitchCompact,
  isSwitchEntry,
  updateTrackedAgent,
  type AgentIdentity,
} from '../conversation/switch-record'
import { withoutContextBlocks } from '../engine/context-block'
import { readJsonlLines } from '../pty/jsonl-lines'
import { KNOWN_ENGINES, LEGACY_ENGINE } from '@kamin/bridge-contracts/types'

/** Claude CLI lines carry no engine field. */
function engineName(engine: unknown): string {
  const id = typeof engine === 'string' && engine ? engine : LEGACY_ENGINE
  return KNOWN_ENGINES.find((info) => info.id === id)?.name ?? id
}

/** Recent visible messages for a new terminal process. The paged transcript in Chat
 * holds the complete history. Never render raw tool output or opaque thinking blocks.
 * When `threadId` is `null` (a multi-engine conversation's unified log), include
 * transferred user/assistant turns from earlier engines and switch notices too. */
export async function recentConsoleMessages(file: string, threadId: string | null): Promise<string> {
  const renderer = new CodexConsoleRenderer()
  const messages: string[] = []
  let tracked: AgentIdentity | null = null
  try {
    const { size } = await stat(file)
    const start = Math.max(0, size - 128 * 1024)
    for await (const line of readJsonlLines(file, { start: Math.max(0, start - 1), end: size })) {
      if (line.start < start) continue
      let entry: CodexTranscriptEntry & JsonlEntry
      try {
        entry = JSON.parse(line.text)
      } catch {
        continue
      }
      if (!entry || entry.isSidechain || entry.isMeta) continue
      const at = Date.parse(entry.timestamp ?? '')
      if (threadId === null && isSwitchEntry(entry)) {
        const summary = formatSwitchCompact(entry, tracked)
        tracked = updateTrackedAgent(tracked, entry)
        if (Number.isFinite(at)) messages.push(renderer.notice('info', `Model switched: ${summary}`, at))
        continue
      }
      if (threadId !== null && (entry.engine !== 'codex' || entry.sessionId !== threadId)) continue
      tracked = updateTrackedAgent(tracked, entry)
      if (entry.type !== 'user' && entry.type !== 'assistant') continue
      if (entry.message?.role !== entry.type) continue
      const content = entry.message.content
      const rawText =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .flatMap((block) => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
                .join('\n')
            : ''
      const text = entry.type === 'user' ? withoutContextBlocks(rawText).trim() : rawText.trim()
      if (!text || !Number.isFinite(at)) continue
      // A chat moved here from another agent keeps each reply under its author.
      if (entry.type === 'assistant' && entry.engine !== 'codex') {
        messages.push(renderer.earlierReply(engineName(entry.engine), text, at))
        continue
      }
      messages.push(
        renderer.render({
          kind: entry.type === 'user' ? 'message.user' : 'message.assistant',
          id: entry.uuid ?? '',
          turnId: '',
          threadId: threadId ?? entry.sessionId ?? '',
          at,
          text,
        }),
      )
    }
  } catch {
    // A missing or rotated transcript does not prevent the native thread from resuming.
  }
  return messages.length ? 'Recent messages from this chat\r\n' + messages.join('') + '\r\nLive events\r\n' : ''
}
