/** Terminal-delivered clear authorizes one new parent, never an observed child. */
export class AntigravityConversationIdentity {
  private line = ''
  private cursor = 0
  private escape = ''
  private uncertain = false
  private clearPending = false
  private readonly children = new Set<string>()

  input(data: string): void {
    for (const ch of data) {
      // A standalone Esc closes a CLI panel; the following key starts fresh
      // input rather than continuing an ANSI escape sequence.
      if (this.escape === '\x1b' && ch !== '[' && ch !== 'O') this.escape = ''
      if (this.escape) {
        this.escape += ch
        if (this.escape.length === 2 && ch === '[') continue
        if (/[A-Za-z~]/.test(ch) || this.escape.length > 32) {
          const movement = /^\x1b\[(\d*)([CD])$/.exec(this.escape)
          if (movement) {
            const distance = Number(movement[1] || 1)
            this.cursor = Math.max(
              0,
              Math.min(this.line.length, this.cursor + (movement[2] === 'C' ? distance : -distance)),
            )
          } else if (['\x1b[H', '\x1bOH', '\x1b[1~'].includes(this.escape)) this.cursor = 0
          else if (['\x1b[F', '\x1bOF', '\x1b[4~'].includes(this.escape)) this.cursor = this.line.length
          else if (this.escape === '\x1b[3~')
            this.line = this.line.slice(0, this.cursor) + this.line.slice(this.cursor + 1)
          else if (!['\x1b[200~', '\x1b[201~'].includes(this.escape)) this.uncertain = true
          this.escape = ''
        }
        continue
      }
      if (ch === '\x1b') this.escape = ch
      else if (ch === '\x15' || ch === '\x03') {
        this.line = ''
        this.cursor = 0
        this.uncertain = false
      } else if (ch === '\r' || ch === '\n') {
        if (!this.uncertain && /^\s*\/(?:clear|reset|new)\s*$/.test(this.line)) this.clearPending = true
        this.line = ''
        this.cursor = 0
        this.uncertain = false
      } else if (ch === '\x7f' || ch === '\b') {
        if (this.cursor > 0) {
          this.line = this.line.slice(0, this.cursor - 1) + this.line.slice(this.cursor)
          this.cursor--
        }
      } else if (ch === '\x01') this.cursor = 0
      else if (ch === '\x05') this.cursor = this.line.length
      else if (ch >= ' ') {
        if (this.line.length >= 4096) this.uncertain = true
        else {
          this.line = this.line.slice(0, this.cursor) + ch + this.line.slice(this.cursor)
          this.cursor++
        }
      } else this.uncertain = true
    }
  }

  accepts(current: string | undefined, event: string, payload: Record<string, unknown>, inTurn: boolean): boolean {
    const incoming = payload.conversationId ?? payload.conversation_id
    if (!current || incoming === current) return true
    if (typeof incoming !== 'string') return false
    if (
      !inTurn &&
      (event === 'PreInvocation' || (event === 'Status' && payload.agent_state === 'idle')) &&
      this.clearPending &&
      !this.children.has(incoming)
    ) {
      this.clearPending = false
      return true
    }
    this.children.add(incoming)
    return false
  }
}
