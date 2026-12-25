// Claude's notes on its work between tool calls. Its journal keeps them in blocks of
// the type its reasoning has. The server marks a note (`narration`); when the CLI
// shows updates (`thinkingDisplay`), every thinking block with text is one.
import { assistantBlocks, type AssistantPart } from './assistant-parts.js'

export interface NoteRecord extends AssistantPart<NoteRecord> {
  thinkingDisplay?: string | undefined
}

export interface ProgressNote {
  /** Of the block, in the record's content. */
  index: number
  text: string
  /** The CLI labels it "summary": it is a retelling, not the model's own words. */
  summary: boolean
}

/** The notes of an assistant record, or of a message joined from its records. */
export function progressNotes(record: NoteRecord): ProgressNote[] {
  const notes: ProgressNote[] = []
  let index = 0
  for (const part of record.__assistantParts ?? [record]) {
    const updates = part.thinkingDisplay === 'updates'
    for (const block of assistantBlocks(part)) {
      if (block?.type === 'thinking' && (updates || block.narration) && block.thinking?.trim()) {
        notes.push({ index, text: block.thinking, summary: !updates })
      }
      index++
    }
  }
  return notes
}
