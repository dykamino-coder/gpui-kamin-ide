/** Terminal-delivered clear authorizes one new parent, never an observed child. */
export class AntigravityConversationIdentity {
  private line = ''
  private escape = ''
  private uncertain = false
  private clearUntil = 0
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
          if (!['\x1b[200~', '\x1b[201~'].includes(this.escape)) this.uncertain = true
          this.escape = ''
        }
        continue
      }
      if (ch === '\x1b') this.escape = ch
      else if (ch === '\x15' || ch === '\x03') {
        this.line = ''
        this.uncertain = false
      } else if (ch === '\r' || ch === '\n') {
        if (!this.uncertain && /^\s*\/(?:clear|reset|new)\s*$/.test(this.line)) this.clearUntil = Date.now() + 30_000
        this.line = ''
        this.uncertain = false
      } else if (ch === '\x7f' || ch === '\b') this.line = this.line.slice(0, -1)
      else if (ch >= ' ') this.line = (this.line + ch).slice(-4096)
      else this.uncertain = true
    }
  }

  accepts(current: string | undefined, event: string, payload: Record<string, unknown>, inTurn: boolean): boolean {
    const incoming = payload.conversationId ?? payload.conversation_id
    if (!current || incoming === current) return true
    if (typeof incoming !== 'string') return false
    if (
      !inTurn &&
      event === 'Status' &&
      payload.agent_state === 'idle' &&
      this.clearUntil > Date.now() &&
      !this.children.has(incoming)
    ) {
      this.clearUntil = 0
      return true
    }
    this.children.add(incoming)
    return false
  }
}
