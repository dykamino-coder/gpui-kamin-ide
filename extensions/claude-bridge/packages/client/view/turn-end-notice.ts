// A turn the engine ended on an error, for every engine alike: the engine's own
// reason, when its limit resets if it says so, and the one thing the app can
// offer next. Such a row stays in view at the end of its turn; failures the
// agent recovered from inside a turn (a failed tool call, a retried API error)
// stay in the turn's fold.
//
// The rows: Claude writes its API-error message as an assistant row
// (`isApiErrorMessage`, `error: 'rate_limit'`, ...); Bridge writes Codex's and
// Antigravity's turn errors, and a turn cut by a server restart, as system rows
// with `level: 'error'` and the same `error` vocabulary (server hooks/turn-end.ts).

import { transportFailure } from '../session/transport-failure.js'
import { userText } from '../session/transcript-roles.js'

export type TurnEndAction = 'switch-model' | 'sign-in' | 'retry'

export interface TurnEndNotice {
  /** The error kind in Claude's vocabulary (`rate_limit`, ...); `unknown` when not named. */
  kind: string
  /** The summary shown in chat. */
  text: string
  /** The underlying diagnostic, only when the person opens Details. */
  details?: string
  /** When the engine says the limit resets, as it says it ("3:04 PM", "in 4h12m"). */
  resets?: string
  action: TurnEndAction
}

interface NoticeRow {
  type?: string
  subtype?: string
  level?: string
  error?: unknown
  content?: unknown
  isApiErrorMessage?: boolean
  message?: { content?: unknown }
}

const ACTIONS: Partial<Record<string, TurnEndAction>> = {
  rate_limit: 'switch-model',
  billing_error: 'switch-model',
  model_not_found: 'switch-model',
  authentication_failed: 'sign-in',
}

// Codex: "... or try again at Dec 20th, 2026 3:04 PM." (codex-rs protocol error.rs);
// Claude: "... · resets 3pm (Europe/Berlin)" / "... will reset at 5pm";
// Gemini: "... quota will reset after 4h12m."
const RESETS = [
  /\btry again at ([^\n]+?)\.?\s*$/im,
  /\breset after ([\dhms ]+?)\.?\s*$/im,
  /\bresets? (?:at |on )?([^\n·•]+?)\.?\s*(?:[·•]|$)/im,
]

/** A Claude limit message of the older form ends with "|<unix seconds>". */
function epochReset(text: string): string | undefined {
  const match = /\|(\d{10})\s*$/.exec(text)
  return match ? new Date(Number(match[1]) * 1000).toISOString() : undefined
}

function resetsOf(text: string): string | undefined {
  for (const pattern of RESETS) {
    const value = pattern.exec(text)?.[1]?.trim()
    if (value) return value
  }
  return epochReset(text)
}

// A gateway can wrap a socket failure in an HTTP response. Use the same
// error codes as the connection status, but this hop is to the provider.
export function providerNetworkNotice(text: string): { text: string; details: string } | null {
  for (const [code] of text.matchAll(/\bE[A-Z_]+\b/g)) {
    switch (transportFailure({ code })) {
      case 'unreachable':
      case 'refused':
      case 'reset':
      case 'timeout':
      case 'dns':
        return {
          text: 'Bridge could not reach the model provider. Check the network and proxy settings on the Bridge server.',
          details: text.trim(),
        }
    }
  }
  return null
}

/** The notice a row stands for, or null when it is not a turn-ending engine error. */
export function turnEndNotice(row: NoticeRow): TurnEndNotice | null {
  let raw: string
  if (row.type === 'system' && row.level === 'error' && row.subtype !== 'api_error') raw = userText(row.content)
  else if (row.type === 'assistant' && row.isApiErrorMessage) raw = userText(row.message?.content)
  else return null
  const kind = typeof row.error === 'string' ? row.error : 'unknown'
  const network = !ACTIONS[kind] && providerNetworkNotice(raw)
  if (network) return { kind, action: 'retry', ...network }
  const resets = resetsOf(raw)
  const text = raw.replace(/\|\d{10}\s*$/, '').trim()
  return { kind, text, ...(resets ? { resets } : {}), action: ACTIONS[kind] ?? 'retry' }
}
