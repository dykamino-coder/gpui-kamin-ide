// How a turn ended, as user hooks see it (Claude Code hooks reference): a turn
// that finished runs Stop, a turn ended by an API error runs StopFailure instead,
// and a turn the user interrupted runs neither. Every engine reports its end
// through this one mapping, so one declaration runs for the same end on Claude
// (native), ChatGPT (Bridge, turn/completed) and Antigravity (native Stop hook).

/** Claude Code's StopFailure `error` vocabulary (the matcher value). */
export type StopFailureError =
  | 'rate_limit'
  | 'authentication_failed'
  | 'billing_error'
  | 'invalid_request'
  | 'model_not_found'
  | 'server_error'
  | 'max_output_tokens'
  | 'unknown'

export type TurnStatus = 'completed' | 'interrupted' | 'failed'
export type TurnEndHook = { event: 'Stop' } | { event: 'StopFailure'; error: StopFailureError; message: string }

// First match wins: a quota answer is a 429 even when it also names the model.
const KINDS: [StopFailureError, RegExp][] = [
  ['rate_limit', /\b429\b|rate.?limit|usage limit|quota|RESOURCE_EXHAUSTED|too many requests/i],
  [
    'authentication_failed',
    /\b401\b|unauthori[sz]ed|UNAUTHENTICATED|not signed in|login required|token (?:is )?(?:expired|invalid|revoked)/i,
  ],
  ['billing_error', /\b402\b|billing|payment required|insufficient credit|credit balance/i],
  ['model_not_found', /model\b[^.]{0,40}\b(?:not found|does not exist)|unknown model/i],
  ['max_output_tokens', /max(?:imum)?[_ ]output[_ ]tokens|output token limit/i],
  ['server_error', /\b5\d\d\b|overloaded|internal server error|service unavailable|\b(?:UNAVAILABLE|INTERNAL)\b/i],
  ['invalid_request', /\b400\b|invalid[_ ]request|INVALID_ARGUMENT/i],
]

/** The error type of an engine's failure text, as Claude Code names it. */
export function stopFailureError(message: string): StopFailureError {
  return KINDS.find(([, re]) => re.test(message))?.[0] ?? 'unknown'
}

/** A chat row's text and level; an error row also names its kind as Claude's
 *  own error rows do (`error: 'rate_limit'` on a usage limit), so the chat shows
 *  a spent quota the same way for every engine. */
export function noteRowFields<L extends string>(level: L, text: string) {
  return { content: text, level, ...(level === 'error' ? { error: stopFailureError(text) } : {}) }
}

/** The hook event a turn end runs, or null when it runs none. */
export function turnEndHook(status: TurnStatus, message?: string): TurnEndHook | null {
  if (status === 'interrupted') return null
  if (status === 'completed') return { event: 'Stop' }
  const text = message?.trim() || 'turn failed'
  return { event: 'StopFailure', error: stopFailureError(text), message: text.slice(0, 2000) }
}

/** agy's Stop hook (docs/hooks): terminationReason ERROR (with `error`) and
 *  USER_CANCELED end the turn whatever fullyIdle says; any other Stop ends it
 *  only when the agent is fully idle. */
export function antigravityTurnEnd(native: Record<string, unknown>): TurnEndHook | null {
  if (native.terminationReason === 'USER_CANCELED') return null
  if (native.terminationReason === 'ERROR')
    return turnEndHook('failed', typeof native.error === 'string' ? native.error : JSON.stringify(native.error ?? ''))
  return native.fullyIdle === true ? turnEndHook('completed') : null
}

/** StopFailure's own input fields (error, error_details, last_assistant_message). */
export function stopFailureInput(end: Extract<TurnEndHook, { event: 'StopFailure' }>) {
  return { error: end.error, error_details: end.message, last_assistant_message: end.message }
}
