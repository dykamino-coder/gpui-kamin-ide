import type { ChatRow } from './chat-row.js'
import { isPromptRow } from './turn-step-rows.js'

// Only the render copy gets the words. A local stub, another interruption
// or an official answer in this turn takes precedence over this preview.
export function showInterrupted(rows: ChatRow[], at: number): void {
  const notice = rows[at]!
  const preview = notice.interruptedPreview
  if (!preview?.question || !preview.id || !preview.text || notice.parentUuid !== preview.question) return
  for (let i = at + 1; i < rows.length && !isPromptRow(rows[i]!); i++) {
    if (rows[i]!.type === 'assistant' || rows[i]!.subtype === 'turn_interrupted') return
  }
  let start = at - 1
  while (start >= 0 && !isPromptRow(rows[start]!)) {
    if (rows[start]!.type === 'assistant') return
    start--
  }
  if (rows[start]?.uuid !== preview.question) return
  rows[at] = { ...notice, content: (notice.content ?? '') + ' The agent may not have the last part of this reply.' }
  rows.splice(at, 0, {
    type: 'assistant', uuid: 'preview-' + notice.uuid, engine: preview.engine,
    parentUuid: preview.question, timestamp: notice.timestamp,
    message: { role: 'assistant', id: preview.id, content: [{ type: 'text', text: preview.text }] },
  })
}
