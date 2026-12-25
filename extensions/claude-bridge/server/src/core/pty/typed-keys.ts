// What the keys typed into the console did to the CLI's composer, as far as the
// keys alone can tell: whether it holds a draft. The CLI's own screen settles
// it when it shows an empty composer (session-input.ts).

const ESC = '\x1b'
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
/** Ctrl+U and Ctrl+C empty the composer, whatever was typed before them. */
const CLEARS: ReadonlySet<string> = new Set(['\x15', '\x03'])
const MAX_SEQUENCE = 64
/** A sequence begun longer ago is not continued by the next key. */
const SEQUENCE_MS = 1000

const printable = (ch: string): boolean => ch >= ' ' && ch !== '\x7f'

/** Replies and focus reports contain no composer edits. Incomplete frames stay conservative. */
export function isTerminalResponseInput(data: string): boolean {
  return data.length > 0 && /^(?:\x1b\[(?:[IO]|[?>]?[\d;]*c|[\d;]+R)|\x1b\]7501;\?(?:\x07|\x1b\\))+$/.test(data)
}

export class TypedKeys {
  /** The composer may hold text the person typed. */
  draft = false
  /** A bracketed paste is still open. */
  pasting = false
  lastAt = 0
  private sequence = ''
  /** The sequence began while the arrows moved through a picker. */
  private sequenceNavigates = false
  /** Inside an OSC reply of the terminal: no keys of the person. */
  private controlString = false

  /** The CLI shows an empty composer. */
  emptied(): void {
    this.draft = false
    this.pasting = false
    this.sequence = ''
    this.sequenceNavigates = false
  }

  /** Follows keys the CLI got; true when Enter was among them. `navigating`: the
   *  arrows move through a picker instead of the history. */
  type(data: string, navigating = false): boolean {
    if (Date.now() - this.lastAt > SEQUENCE_MS) {
      this.sequence = ''
      this.controlString = false
    }
    let entered = false
    for (const ch of data) {
      // Clearing always belongs to the composer, even after an incomplete sequence.
      if (CLEARS.has(ch)) this.cleared()
      else if (this.continuesSequence(ch)) this.extendSequence(ch, navigating)
      else if (ch === ESC) {
        this.sequence = ch
        this.sequenceNavigates = navigating
      } else if (this.pasting) this.draft = true
      else if (ch === '\r' || ch === '\n') {
        this.draft = false
        entered = true
      }
      // Backspace stays conservative: the server cannot count graphemes.
      else if (printable(ch)) this.draft = true
    }
    this.lastAt = Date.now()
    return entered
  }

  private cleared(): void {
    this.sequence = ''
    this.controlString = false
    this.pasting = false
    this.draft = false
  }

  private continuesSequence(ch: string): boolean {
    if (this.controlString) return true
    if (!this.sequence) return false
    const continues = this.sequence === ESC ? '[O]'.includes(ch) : ch >= ' ' && ch <= '~'
    if (!continues || this.sequence.length > MAX_SEQUENCE) this.sequence = ''
    return this.sequence !== ''
  }

  private extendSequence(ch: string, navigating: boolean): void {
    if (this.controlString) {
      if (ch === '\x07' || (this.sequence === ESC && ch === '\\')) {
        this.controlString = false
        this.sequence = ''
      } else this.sequence = ch === ESC ? ch : ''
      return
    }
    const sequence = (this.sequence += ch)
    if (sequence === '\x1b[' || sequence === '\x1bO') return
    if (sequence === '\x1b]') {
      this.controlString = true
      this.sequence = ''
    } else if (sequence.startsWith('\x1bO') || (ch >= '@' && ch <= '~')) {
      this.sequence = ''
      if (sequence === PASTE_START) this.pasting = true
      else if (sequence === PASTE_END) this.pasting = false
      // Up recalls a message whose text the server cannot see.
      else if (this.pasting || (/^\x1b[[O]A$/.test(sequence) && !this.sequenceNavigates && !navigating))
        this.draft = true
    } else if (sequence.length > MAX_SEQUENCE) {
      this.sequence = ''
      this.draft = true
    }
  }
}
