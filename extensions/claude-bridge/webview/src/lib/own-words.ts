// What the person wrote in a message, without what the composer added to it:
// the block that names the open file (useTabSend.ts) and the paths of uploads.
import { splitUploads } from './split-uploads'

export interface EditorContext {
  openedFile?: string
  selectedRange?: { line?: number; startLine?: number; endLine?: number }
  selectionLabel?: string
  selectedChars?: number
  truncated?: boolean
  textInSelectedRange?: string | null
}

const EDITOR_CTX_RE = /\n*```json editor-context\n([\s\S]*?)\n```\s*$/

/** The model still sees the block: only what is shown or reused goes through here. */
export function splitEditorContext(text: string): { body: string; ctx: EditorContext | null } {
  const m = EDITOR_CTX_RE.exec(text)
  if (!m) return { body: text, ctx: null }
  try {
    const ctx = JSON.parse(m[1]!) as EditorContext
    return { body: text.slice(0, m.index).replace(/\n+$/, ''), ctx }
  } catch {
    return { body: text, ctx: null }
  }
}

/** The block and the paths the composer puts behind it, when nobody said how many. */
const ADDED = /\n*```json editor-context\n(?:(?!```)[^\n]*\n)*```(?:\n[^\n]+)*\s*$/

export function ownWords(message: string): string {
  return splitUploads(message).text.replace(ADDED, '').trim()
}