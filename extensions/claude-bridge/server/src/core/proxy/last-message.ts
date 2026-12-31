// The last message of a request body, read while the body goes through. A long
// chat sends megabytes of history with every question: none of it is kept, only
// the message being read and the one that may turn out to be the last.
import { Buffer } from 'node:buffer'

/** A larger message is not kept: no question a person wrote is that long. */
const MESSAGE_LIMIT = 1024 * 1024
const [QUOTE, BACKSLASH, COLON, COMMA] = [0x22, 0x5c, 0x3a, 0x2c]
const [OPEN_ARRAY, CLOSE_ARRAY, OPEN_OBJECT, CLOSE_OBJECT] = [0x5b, 0x5d, 0x7b, 0x7d]
const SPACE = 0x20
/** Inside the body's object, and inside its array of messages. */
const BODY = 1
const LIST = 2
const NAME = 'messages'

export class LastMessage {
  private depth = 0
  private ended = false
  private inString = false
  /** The string of the chunk before ended in an odd run of backslashes. */
  private escaped = false
  /** The last string of the body's own object, no longer than a name of interest. */
  private name = ''
  private key = ''
  private inList = false
  private open = false
  private pieces: Buffer[] = []
  private bytes = 0
  /** Undefined: there was none, or it was too large. */
  private last: Buffer | undefined

  push(chunk: Buffer): void {
    let begin = 0
    let at = this.inString ? this.string(chunk, 0, this.escaped) : 0
    while (at < chunk.length) {
      const byte = chunk[at]!
      if (byte === QUOTE) {
        if (this.inList && this.depth === LIST) this.last = undefined
        if (this.depth === BODY) this.name = ''
        this.inString = true
        at = this.string(chunk, at + 1, false)
        continue
      }
      if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) {
        if (this.inList && this.depth === LIST) {
          this.open = byte === OPEN_OBJECT
          if (!this.open) this.last = undefined
          begin = at
        } else if (this.depth === BODY) this.inList = this.key === NAME && byte === OPEN_ARRAY
        this.depth++
      } else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
        this.depth--
        if (this.open && this.depth === LIST) {
          this.keep(chunk.subarray(begin, at + 1))
          this.settle()
        }
        if (this.depth === BODY) this.inList = false
        if (!this.depth) this.ended = true
      } else if (this.depth === BODY) {
        if (byte === COLON) {
          this.key = this.name
          // Of two equal names JSON takes the later one.
          if (this.key === NAME) this.last = undefined
        }
      } else if (this.inList && this.depth === LIST && byte > SPACE && byte !== COMMA) this.last = undefined
      at++
    }
    if (this.open) this.keep(chunk.subarray(begin))
  }

  /** Whole once the body went through. A trailing system message is passed over;
   *  nothing else is: an answer or a tool result never points to an older question. */
  read(): unknown {
    return this.ended && this.last ? parsed(this.last) : undefined
  }

  /** From inside a string to the byte after it, or to the end of the chunk. */
  private string(chunk: Buffer, from: number, escaped: boolean): number {
    for (let start = from; ;) {
      const quote = chunk.indexOf(QUOTE, start)
      const end = quote < 0 ? chunk.length : quote
      let run = end
      while (run > start && chunk[run - 1] === BACKSLASH) run--
      // Only a run that reaches the start of the chunk goes on from the one before.
      const odd = ((end - run) % 2 === 1) !== (escaped && run === start)
      if (quote < 0 || !odd) {
        if (this.depth === BODY && this.name.length <= NAME.length)
          this.name += chunk.toString('latin1', from, Math.min(end, from + NAME.length + 1))
        this.inString = quote < 0
        this.escaped = quote < 0 && odd
        return quote < 0 ? chunk.length : quote + 1
      }
      start = quote + 1
      escaped = false
    }
  }

  private keep(piece: Buffer): void {
    this.bytes += piece.length
    if (this.bytes <= MESSAGE_LIMIT) this.pieces.push(piece)
    else this.pieces = []
  }

  private settle(): void {
    const whole = this.bytes <= MESSAGE_LIMIT ? Buffer.concat(this.pieces, this.bytes) : undefined
    this.open = false
    this.pieces = []
    this.bytes = 0
    // Quotes inside a text are escaped, so this finds only a whole string.
    if (whole?.includes('"system"') && (parsed(whole) as { role?: unknown } | undefined)?.role === 'system') return
    this.last = whole
  }
}

function parsed(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return undefined
  }
}
