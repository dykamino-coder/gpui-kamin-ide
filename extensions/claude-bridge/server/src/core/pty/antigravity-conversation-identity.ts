import { antigravityCommandOperation } from '../../shared/antigravity-chat-commands'
import { parseTerminalCommand } from '../../shared/terminal-command'

/** A delivered navigation command authorizes one parent, never an observed child. */
export class AntigravityConversationIdentity {
  private line: string[] = []
  private cursor = 0
  private escape = ''
  private controlString = false
  private paste = false
  private uncertain = false
  private clearPending = false
  private resumeTarget?: string
  private candidate?: string
  private readonly children = new Set<string>()

  input(data: string): void {
    for (const ch of data) {
      if (this.controlString) {
        if (ch === '\x07' || (this.escape === '\x1b' && ch === '\\')) {
          this.controlString = false
          this.escape = ''
        } else this.escape = ch === '\x1b' ? ch : ''
        continue
      }
      // A standalone Esc closes a CLI panel; the following key starts fresh
      // input rather than continuing an ANSI escape sequence.
      if (this.escape === '\x1b' && !['[', 'O', ']', 'P', '^', '_'].includes(ch)) this.escape = ''
      if (this.escape) {
        this.escape += ch
        if (/^\x1b[\]P^_]$/.test(this.escape)) {
          this.controlString = true
          this.escape = ''
          continue
        }
        if (this.escape === '\x1b[' || this.escape === '\x1bO') continue
        if ((ch >= '@' && ch <= '~') || this.escape.length > 64) {
          const movement = /^\x1b(?:\[(\d*)|O)([CD])$/.exec(this.escape)
          if (movement) {
            const distance = Number(movement[1] || 1)
            this.cursor = Math.max(
              0,
              Math.min(this.line.length, this.cursor + (movement[2] === 'C' ? distance : -distance)),
            )
          } else if (['\x1b[H', '\x1bOH', '\x1b[1~'].includes(this.escape)) this.cursor = 0
          else if (['\x1b[F', '\x1bOF', '\x1b[4~'].includes(this.escape)) this.cursor = this.line.length
          else if (this.escape === '\x1b[3~') this.line.splice(this.cursor, 1)
          else if (this.escape === '\x1b[200~') this.paste = true
          else if (this.escape === '\x1b[201~') this.paste = false
          else if (!/^\x1b\[(?:[IO]|[?>]?[\d;]*c|[\d;]+R)$/.test(this.escape)) this.uncertain = true
          this.escape = ''
        }
        continue
      }
      if (ch === '\x1b') this.escape = ch
      else if (this.paste && (ch < ' ' || ch === '\x7f')) this.uncertain = true
      else if (ch === '\x15' || ch === '\x03') {
        this.line = []
        this.cursor = 0
        this.uncertain = false
      } else if (ch === '\r' || ch === '\n') {
        if (!this.uncertain) {
          const command = parseTerminalCommand(this.line.join(''))
          const operation = command && antigravityCommandOperation(command.name)
          if (operation?.completion === 'clear' && !command?.argument) {
            this.clearPending = true
            this.resumeTarget = undefined
          } else {
            if (operation?.completion === 'resume') {
              this.clearPending = true
              this.resumeTarget = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(command!.argument)
                ? command!.argument.toLowerCase()
                : undefined
            }
          }
        }
        this.line = []
        this.cursor = 0
        this.uncertain = false
      } else if (ch === '\x7f' || ch === '\b') {
        if (this.cursor > 0) {
          this.line.splice(this.cursor - 1, 1)
          this.cursor--
        }
      } else if (ch === '\x01') this.cursor = 0
      else if (ch === '\x05') this.cursor = this.line.length
      else if (ch >= ' ') {
        if (this.line.length >= 4096) this.uncertain = true
        else {
          this.line.splice(this.cursor, 0, ch)
          this.cursor++
        }
      } else this.uncertain = true
    }
  }

  accepts(current: string | undefined, event: string, payload: Record<string, unknown>, inTurn: boolean): boolean {
    const incoming = payload.conversationId ?? payload.conversation_id
    if (typeof incoming !== 'string') return false
    if (incoming === this.candidate) return true
    if (this.candidate) return false
    if (!current) {
      this.candidate = incoming
      return true
    }
    if (incoming === current) return true
    if (
      !inTurn &&
      (event === 'PreInvocation' || (event === 'Status' && payload.agent_state === 'idle')) &&
      this.clearPending &&
      (!this.resumeTarget || incoming === this.resumeTarget) &&
      !this.children.has(incoming)
    ) {
      this.candidate = incoming
      return true
    }
    this.children.add(incoming)
    return false
  }

  /** Consume the terminal permission only after the owner published the switch. */
  committed(): void {
    this.clearPending = false
    this.resumeTarget = undefined
    this.candidate = undefined
  }

  /** A closed navigation picker cannot authorize a later unrelated hook. */
  cancelled(): void {
    this.committed()
  }
}
