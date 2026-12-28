// Bridge's hidden context inside a user turn: how it is written, and how the
// readers of a native transcript leave it out.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac, randomBytes } from 'node:crypto'
import { JOINERS } from '@kamin/bridge-submissions'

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

/** What a signature and its length are of: the Claude CLI keeps or drops a joiner by the letters around it. */
const signed = (block: string): string => block.replace(JOINERS, '')

const signatureOf = (key: Buffer, text: string): string => createHmac('sha256', key).update(text).digest('hex')

/** The end of the block at `from`, whose signed text has this length. */
function blockEnd(text: string, from: number, length: number): number {
  let end = from + length
  for (let own = signed(text.slice(from, end)).length; own < length && end < text.length;) {
    const more = text.slice(end, end + length - own)
    end += more.length
    own += signed(more).length
  }
  return end
}

interface SignedBlock {
  start: number
  end: number
  block: string
  /** The blank line that sets it apart: before it, or after it. Both are inside `start` and `end`. */
  before: string
  after: string
}

/** The blocks Bridge signed in a text, in order: only authenticated, length-delimited ones. */
export function contextBlocks(text: string): SignedBlock[] {
  const blocks: SignedBlock[] = []
  if (!text.includes('<!-- bridge-context hmac=')) return blocks
  const marker = /<!-- bridge-context hmac=([a-f0-9]{64}) length=(\d+) -->\n/g
  const key = signingKey(false)
  if (!key) return blocks
  // Blocks before the words follow each other: each takes the blank line behind it.
  let lead = 0
  let match: RegExpExecArray | null
  while ((match = marker.exec(text))) {
    const leading = match.index === lead
    if (!leading && text.slice(match.index - 2, match.index) !== '\n\n') continue
    const length = Number(match[2])
    if (!Number.isSafeInteger(length)) continue
    const from = match.index + match[0].length
    // The rows of earlier versions are signed with their joiners.
    const plain = text.slice(from, from + length)
    const asIs = plain.length === length && signatureOf(key, plain) === match[1]
    const till = asIs ? from + length : blockEnd(text, from, length)
    const block = text.slice(from, till)
    const own = signed(block)
    if (!asIs && (own.length !== length || signatureOf(key, own) !== match[1])) continue
    const before = leading ? '' : '\n\n'
    const after = leading && text.startsWith('\n\n', till) ? '\n\n' : ''
    const end = till + after.length
    if (leading) lead = end
    blocks.push({ start: match.index - before.length, end, block, before, after })
    marker.lastIndex = end
  }
  return blocks
}

const without = (text: string, blocks: SignedBlock[]): string =>
  blocks.reduceRight((rest, { start, end }) => rest.slice(0, start) + rest.slice(end), text)

/** Only authenticated context added by Bridge is hidden. */
export function withoutContextBlocks(text: string): string {
  return without(text, contextBlocks(text))
}

export function signedContexts(text: string): string[] {
  return contextBlocks(text).map(({ block }) => block)
}

/** Remove a specific family of signed records without changing unrelated context. */
export function withoutSignedPrefix(text: string, prefix: string): string {
  if (!text.includes(prefix)) return text
  return without(
    text,
    contextBlocks(text).filter(({ block }) => block.startsWith(prefix)),
  )
}

function contextMarker(block: string): string {
  const own = signed(block)
  return `<!-- bridge-context hmac=${signatureOf(signingKey(true)!, own)} length=${own.length} -->\n${block}`
}

/** `text` with each part changed, and with its blocks signed again as they are then. */
export function changeWithContext(
  text: string,
  change: (part: string, hidden: boolean) => string,
  hidden = false,
): string {
  let done = ''
  let at = 0
  for (const { start, end, block, before, after } of contextBlocks(text)) {
    done +=
      change(text.slice(at, start), hidden) + before + contextMarker(changeWithContext(block, change, true)) + after
    at = end
  }
  return done + change(text.slice(at), hidden)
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
