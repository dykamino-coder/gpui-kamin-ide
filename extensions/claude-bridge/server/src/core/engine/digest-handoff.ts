// The handoff text of an engine switch, from the conversation digest.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { abandonedRanges } from '../conversation/active-history'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { restoreHistoryMessage } from '../pty/message-file'
import { HANDOFF_BUDGET_BYTES, readHandoff } from './handoff'
import type { Handoff, HandoffSource } from './handoff-source'
import { fromDigest } from './handoff-text'
import { digestOf } from './transcript-digest'
import { TurnDigest } from './turn-digest'

/** Reuse the digest for ordinary attachments. For file-backed messages the
 * verified original depends on this conversation's upload roots. */
export async function handoffFromLog(
  file: string,
  source: HandoffSource,
  options: { budgetBytes?: number } = {},
): Promise<Handoff | null> {
  const budget = options.budgetBytes ?? HANDOFF_BUDGET_BYTES
  const d = await digestOf(file, budget)
  // The digest describes the archive, including abandoned requests.
  if (d && (await abandonedRanges(file)).length) return readHandoff(file, source, options)
  const roots = source.messageFileRoots
  if (d?.handoff.hasMessageFile !== false && roots?.some((root) => fs.existsSync(root + '/.bridge-uploads')))
    return readHandoff(file, source, options)
  const h = d ? d.handoff.clone() : new TurnDigest(budget)
  if (d && d.size > d.end) {
    try {
      const fh = await fsp.open(file, 'r')
      try {
        const buf = Buffer.allocUnsafe(d.size - d.end)
        const { bytesRead } = await fh.read(buf, 0, buf.length, d.end)
        const text = buf.toString('utf8', 0, bytesRead)
        if (text.trim()) h.add(restoreHistoryMessage(JSON.parse(text) as JsonlEntry, roots), d.lines)
      } finally {
        await fh.close()
      }
    } catch {
      /* torn line */
    }
  }
  return fromDigest(h.finish(), source, budget)
}
