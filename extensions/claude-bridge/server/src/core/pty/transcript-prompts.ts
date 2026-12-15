// Which transcript records are stored prompts, and whether one stores a given text.
// The same rows and the same comparison as the clients' queue matcher
// (the public submission contract), so a receipt and the transcript agree.
import { mainPromptText, normalizePrompt } from '../../../packages/submission-contract/index'
import type { JsonlEntry } from '../../shared/jsonl-types'

export { normalizePrompt }

export interface PromptRow {
  uuid: string
  text: string
  /** CLI time of the record in ms, or NaN without one. */
  at: number
}

/** The main-thread prompt a record stores: a prompt line, or a prompt the
 * CLI delivered mid-turn from its queue. Tool results, meta rows and
 * sub-agent rows are not prompts. */
export function promptRow(row: JsonlEntry): PromptRow | undefined {
  if (typeof row.uuid !== 'string') return
  const text = mainPromptText(row)
  if (text === undefined) return undefined
  return { uuid: row.uuid, text: normalizePrompt(text), at: row.timestamp ? Date.parse(row.timestamp) : NaN }
}

export function storesPrompt(row: PromptRow, normalized: string): boolean {
  return row.text === normalized
}
