import fs from 'fs'
import { SESSION_CONTEXT_OPEN } from '../codex/normalize'

/** The first thing the user asked in a projected transcript (for /resume). */
export function firstPrompt(file: string): string {
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(256 * 1024)
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0)
    for (const line of buffer.subarray(0, read).toString('utf8').split('\n')) {
      try {
        const entry = JSON.parse(line) as { type?: unknown; message?: { content?: unknown } }
        if (entry.type !== 'user') continue
        const content = entry.message?.content
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                  .map((block: { type?: unknown; text?: unknown }) =>
                    block.type === 'text' ? String(block.text ?? '') : '',
                  )
                  .join(' ')
              : ''
        const prompt = text.replace(/\s+/g, ' ').trim()
        if (prompt && !prompt.startsWith(SESSION_CONTEXT_OPEN))
          return prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt
      } catch {
        /* torn or partial line */
      }
    }
  } finally {
    fs.closeSync(fd)
  }
  return ''
}
