// Only the render copy can contain provisional words. The store, branch,
// retry, export and the engine's next input still see the original rows.
import type { ChatRow } from './chat-row.js'
import { isPromptRow } from './turn-step-rows.js'

// Visit cuts backwards so an insertion cannot shift any unvisited index.
// Only the visible array is ours. A late flush, or a paused stub sorted
// after canonical rows, can put the notice before its own answer.
export function showInterrupted(visible: ChatRow[], at: number): void {
  const notice = visible[at]!
  const preview = notice.interruptedPreview
  if (preview?.id) {
    let end = at
    for (let i = at + 1; i < visible.length; i++) {
      const row = visible[i]!
      if (isPromptRow(row)) break
      // Only the most recent interruption of a question can supply words.
      // Earlier notices keep their reasons even if the last one was cleared.
      if (row.subtype === 'turn_interrupted') return
      if (row.type === 'assistant' && row.message?.id === preview.id) end = i
      else if (row.type === 'assistant') return
    }
    if (end > at) {
      visible.splice(at, 1)
      visible.splice(end, 0, notice)
      at = end
    }
  }
  const last = visible[at - 1]
  if (last?.isAbortedMidStream) visible[at - 1] = { ...last, isAbortedMidStream: false }
  if (!preview?.question || !preview.id || typeof preview.text !== 'string' || !preview.text.trim()) return

  let start = at - 1
  while (start >= 0 && !isPromptRow(visible[start]!)) start--
  if (visible[start]?.uuid !== preview.question) return

  // Keep tools and thinking intact. Extend only the last matching text block.
  let paused = false
  let written = ''
  let extend: ((suffix: string) => void) | undefined
  for (let i = start + 1; i < at; i++) {
    const row = visible[i]!
    const message = row.message
    if (row.type !== 'assistant') continue
    if (message?.stop_reason && message.stop_reason !== 'tool_use') return
    if (message?.id !== preview.id) continue
    if (message.stop_reason || row.__streaming) return
    if (row.__streaming === false) paused = true
    const content = message.content
    const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content
    blocks?.forEach((block, index) => {
      if (block.type !== 'text' || !block.text) return
      written += block.text
      extend = suffix => {
        const copy = blocks.slice()
        copy[index] = { ...block, text: block.text + suffix }
        visible[i] = { ...row, message: { ...message, content: copy } }
      }
    })
  }
  if (!preview.text.startsWith(written) || (written === preview.text && !paused)) return
  if (extend) {
    if (written !== preview.text) extend(preview.text.slice(written.length))
  } else {
    visible.splice(at++, 0, {
      type: 'assistant', uuid: 'preview-' + notice.uuid, engine: preview.engine,
      parentUuid: notice.parentUuid ?? null, timestamp: notice.timestamp,
      message: { role: 'assistant', id: preview.id, content: [{ type: 'text', text: preview.text }] },
    })
  }
  visible[at] = { ...notice, content: (notice.content ?? '') + ' The agent may not have the last part of this reply.' }
}
