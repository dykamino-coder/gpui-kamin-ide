// The rules for certain files that a request of the CLI already carries. Bridge
// puts such a rule into a tool's result under RULE_MARK (pty/tool-rules.ts), and
// each request repeats the whole context it is made from. So what is found here
// is what the model still has: also after a compaction, a return to an earlier
// prompt or `/clear`, and in a child agent.
import { Buffer } from 'node:buffer'

/** Followed by the rule's id and `]`. */
export const RULE_MARK = '# Rule for this file ['
export const RULE_ID_LENGTH = 12

const MARK = Buffer.from(RULE_MARK)
const WHOLE = MARK.length + RULE_ID_LENGTH

/** Reads a body in chunks; only a tail shorter than one mark is kept between them. */
export class RuleMarks {
  readonly ids = new Set<string>()
  private tail: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): void {
    const window = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk
    for (let at = window.indexOf(MARK); at >= 0; at = window.indexOf(MARK, at + 1))
      if (at + WHOLE <= window.length) this.ids.add(window.toString('latin1', at + MARK.length, at + WHOLE))
    this.tail = Buffer.from(window.subarray(Math.max(0, window.length - WHOLE + 1)))
  }
}
