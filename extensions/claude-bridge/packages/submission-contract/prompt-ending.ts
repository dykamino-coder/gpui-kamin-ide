// How the CLI's transcript records a prompt that ended before the model was
// called: a hook refused or stopped it, a plugin dropped it, or its hooks gave
// no answer. The record is the CLI's own word on that prompt, so it settles the
// message like a stored prompt row does, only the other way.
//
// The rule is the CLI's (2.1.354, `promptSubmitEnding`): `promptKept` alone says
// whether the message stays in the conversation; the kind only says why it
// ended. A kind this list does not know counts as absent, with its reason.
import { isMainTranscriptRow, type TranscriptScope } from './prompt-text.js'

const KINDS = {
  blocked_by_hook: 'a hook blocked it.',
  stopped_by_hook: 'a hook stopped it.',
  dropped_by_hook: 'a plugin dropped it.',
  not_passed_on: 'a plugin answered it and did not pass it on.',
  no_verdict: 'its hooks gave no answer.',
} as const
const NO_VERDICT: Record<string, string> = {
  interrupted: 'it was interrupted before its hooks answered.',
  hook_failed: 'its hook failed.',
  hook_timed_out: 'its hook did not answer in time.',
  callback_timed_out: 'its hook did not answer in time.',
  remote_run_timed_out: 'its hook did not answer in time.',
  hooks_never_ran: 'its hooks could not run.',
}
/** The reason Bridge's module gives the CLI for a prompt the person stopped (cli-mod/hooks/protocol.js). */
export const STOPPED_BEFORE_RUN = 'Stopped before it ran.'
/** A reason is a hook's own text, of any length; a chat line and a notice show this much. */
const REASON_LIMIT = 2000

export interface PromptEnding {
  kind?: keyof typeof KINDS
  noVerdict?: string
  reason?: string
}
export interface EndedPrompt extends PromptEnding {
  /** The message stays in the conversation and is read with the next one. */
  kept: boolean
  /** The message as the CLI quotes it; absent when the record does not. */
  prompt?: string
}

export interface PromptEndingRow extends TranscriptScope {
  type: string
  level?: string
  content?: unknown
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** The end of a person's prompt this row records; undefined for every other row. */
export function promptEnding(row: PromptEndingRow): EndedPrompt | undefined {
  if (row.type !== 'system') return undefined
  const { promptSubmitEnding, promptHookNotice } = row as { promptSubmitEnding?: unknown; promptHookNotice?: unknown }
  const end = record(promptSubmitEnding)
  // `notice`: the prompt was a report of a subagent or a timer, not a message.
  if (!end || typeof end.promptKept !== 'boolean' || row.level === 'notice' || !isMainTranscriptRow(row)) return undefined
  const prompt = quotedPrompt(row.content, record(promptHookNotice))
  return { kept: end.promptKept, ...readEnding(record(end.ending)), ...(prompt === undefined ? {} : { prompt }) }
}

function readEnding(ending: Record<string, unknown> | undefined): PromptEnding {
  const kind = ending?.kind
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) return {}
  const why = ending!.noVerdictKind
  const reason = typeof ending!.reason === 'string' ? ending!.reason.trim() : ''
  return {
    kind: kind as keyof typeof KINDS,
    ...(kind === 'no_verdict' && typeof why === 'string' && Object.hasOwn(NO_VERDICT, why) ? { noVerdict: why } : {}),
    ...(reason ? { reason } : {}),
  }
}

/** The offsets are right only for the very text they were counted in. */
function quotedPrompt(content: unknown, notice: Record<string, unknown> | undefined): string | undefined {
  const at = notice?.promptAt
  if (typeof content !== 'string' || notice?.contentLength !== content.length) return undefined
  return Number.isSafeInteger(at) && (at as number) > 0 && (at as number) <= content.length
    ? content.slice(at as number)
    : undefined
}

function because({ kind, noVerdict, reason }: PromptEnding): string {
  if (kind === 'dropped_by_hook' && reason === STOPPED_BEFORE_RUN) return 'you stopped it before it ran.'
  const why = noVerdict ? NO_VERDICT[noVerdict]! : kind ? KINDS[kind] : 'it ended before the model was called.'
  if (!reason) return why
  return `${why} ${reason.length > REASON_LIMIT ? `${reason.slice(0, REASON_LIMIT)}…` : reason}`
}

/** What the sender of a message that did not stay is told, whichever engine turned it away. */
export function promptRefusal(ending: PromptEnding): string {
  return `Not sent: ${because(ending)}`
}

/** The chat line of an ended prompt: what became of it and why, without the
 *  hook's command line the CLI prints into its own text. */
export function promptEndingText(ended: EndedPrompt): string {
  if (!ended.kept) return promptRefusal(ended)
  return `The model did not answer this message: ${because(ended)}\nThe message stays in the chat and is read with the next one.`
}
