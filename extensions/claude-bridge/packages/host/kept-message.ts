import { KEPT_PREVIEW_CHARS, NEWER_INPUT } from '@kamin/bridge-submissions'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** What every view is told of a message kept whole beside the input. `why`: what its refusal said. */
export function keptMessage(id: string, value: WorkspaceDraft, why: unknown, reason = NEWER_INPUT, size = ''): Record<string, unknown> {
  return { id, state: 'cancelled', rejected: true, cancelable: false,
    kept: { bytes: Buffer.byteLength(value.text), preview: value.text.slice(0, KEPT_PREVIEW_CHARS), files: value.attachments.length },
    warning: [whyRefused(why), waits(reason), size].filter(Boolean).join(' ') }
}

export const sameDraft = (a: WorkspaceDraft, b: WorkspaceDraft): boolean => a.text === b.text &&
  JSON.stringify(a.attachments.map(({ path }) => path)) === JSON.stringify(b.attachments.map(({ path }) => path))

/** The server names the reason; the card says where the message is now.
 *  An older server says "Returned to your input" of every Escape. */
function whyRefused(warning: unknown): string {
  if (typeof warning !== 'string' || !warning) return ''
  return warning.replace(/^Returned to your input: /, 'Not sent: ').replace(/[^.!?…]$/, '$&.')
}

/** Newer text in the input needs no word: every card says that it stays there. */
function waits(reason: string): string {
  if (reason === NEWER_INPUT) return ''
  return `The input could not take it: ${reason.replace(/[^.!?…]$/, '$&.')} Clear or shorten the input first.`
}
/** Why the draft took no message. The system's own words name files the person never sees. */
export function notWritten(error: unknown): string {
  const { code } = Object(error) as NodeJS.ErrnoException
  if (code === 'ENOSPC') return 'the disk is full.'
  if (code) return `its file could not be written (${code}).`
  return errorText(error)
}
