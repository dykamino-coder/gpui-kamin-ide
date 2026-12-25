// Native transcript lines a copy could not use are kept next to the unified log.

import fs from 'node:fs'
import path from 'node:path'
import { warnLog } from '../logging'

/** Bytes of a skipped line kept for analysis. */
export const KEEP_RAW_BYTES = 64 * 1024

/** Where skipped native lines of a unified log are kept (no `.jsonl`: engines list those). */
export function skippedLinesPath(logFile: string): string {
  return `${logFile}.skipped`
}

export interface CorruptLine {
  file: string
  from: number
  to: number
  reason: string
}

export interface SkippedLine extends CorruptLine {
  /** The line's bytes (only the head of a line past the line limit). */
  raw: Buffer
}

export class SkippedLines {
  /** What a retry of an uncommitted batch must not write or report again (file:from). */
  private readonly kept = new Set<string>()
  private readonly reported = new Set<string>()

  constructor(
    private readonly logFile: string,
    private readonly onCorruptLine?: (line: CorruptLine) => void,
  ) {}

  /** Keep the lines, then report them. Throws when they cannot be kept: the
   *  copy position must not move past them. */
  keep(lines: readonly SkippedLine[]): void {
    const fresh = lines.filter((line) => !this.kept.has(keyOf(line)))
    if (fresh.length > 0) {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true })
      fs.appendFileSync(skippedLinesPath(this.logFile), fresh.map(recordOf).join(''))
      for (const line of fresh) this.kept.add(keyOf(line))
    }
    for (const { file, from, to, reason } of lines) this.report({ file, from, to, reason })
  }

  /** The copy position moved past the lines kept so far. */
  committed(): void {
    this.kept.clear()
    this.reported.clear()
  }

  private report(line: CorruptLine): void {
    if (this.reported.has(keyOf(line))) return
    this.reported.add(keyOf(line))
    warnLog('Conversation copy skipped an unreadable transcript line', {
      ...line,
      keptIn: skippedLinesPath(this.logFile),
    })
    this.onCorruptLine?.(line)
  }
}

const keyOf = (line: CorruptLine) => `${line.file}:${line.from}`

function recordOf({ file, from, to, reason, raw }: SkippedLine): string {
  const truncated = raw.length < to - from - 1
  return JSON.stringify({ file, from, to, reason, raw: raw.toString('utf8'), ...(truncated && { truncated }) }) + '\n'
}
