// Bridge's hidden context inside a user turn: how it is written, and how the
// readers of a native transcript leave it out.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac, randomBytes } from 'node:crypto'

/** Hidden context Bridge adds to a user turn. The chat does not show it, and
 *  later handoffs leave it out (it repeats what the log already holds). */
export const CONTEXT_TAG = 'bridge-context'

/** The signature delimits authenticated input on the server. Clients also
 * require the context tags so that hook output never becomes draft text. */
export function promptHookContext(context: readonly string[]): string {
  return [`<${CONTEXT_TAG}>`, ...context, `</${CONTEXT_TAG}>`].join('\n\n')
}

// Native transcripts preserve text but have no Bridge metadata channel. A
// persistent local signature distinguishes our appended context from literal
// user markup, including after a server restart.
function signingKey(create: boolean): Buffer | null {
  const file = path.join(os.homedir(), '.kamin-bridge', 'context-signing-key')
  try {
    return fs.readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (!create) return null
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return fs.readFileSync(file)
}

/** Only authenticated, length-delimited context added by Bridge is hidden. */
export function withoutContextBlocks(text: string): string {
  return stripSigned(text)
}

export function signedContexts(text: string): string[] {
  const blocks: string[] = []
  stripSigned(text, blocks)
  return blocks
}

/** Remove a specific family of signed records without changing unrelated context. */
export function withoutSignedPrefix(text: string, prefix: string): string {
  return text.includes(prefix) ? stripSigned(text, undefined, prefix) : text
}

function stripSigned(text: string, blocks?: string[], prefix?: string): string {
  const marker = /(^|\n\n)<!-- bridge-context hmac=([a-f0-9]{64}) length=(\d+) -->\n/g
  if (!text.includes('<!-- bridge-context hmac=')) return text
  const key = signingKey(false)
  if (!key) return text
  let match: RegExpExecArray | null
  while ((match = marker.exec(text))) {
    const length = Number(match[3])
    if (!Number.isSafeInteger(length)) continue
    const start = match.index + match[0].length
    const block = text.slice(start, start + length)
    if (block.length !== length || createHmac('sha256', key).update(block).digest('hex') !== match[2]) continue
    if (prefix && !block.startsWith(prefix)) {
      marker.lastIndex = start + length
      continue
    }
    blocks?.push(block)
    // A leading block is separated from the user's text by a blank line.
    const end = match[1] === '' && text.startsWith('\n\n', start + length) ? start + length + 2 : start + length
    text = text.slice(0, match.index) + text.slice(end)
    marker.lastIndex = match.index
  }
  return text
}

function contextMarker(block: string): string {
  const signature = createHmac('sha256', signingKey(true)!).update(block).digest('hex')
  return `<!-- bridge-context hmac=${signature} length=${block.length} -->\n${block}`
}

/** A user message with Bridge's hidden context after it. */
export function withContextBlock(text: string, block: string): string {
  return `${text}\n\n${contextMarker(block)}`
}

/** A user message with Bridge's hidden context before it: the message must not
 *  open with what it starts with (a typed `/command` the engine's CLI would
 *  take as its own command), while the chat still shows only the user's text. */
export function withLeadingContextBlock(text: string, block: string): string {
  return `${contextMarker(block)}\n\n${text}`
}
