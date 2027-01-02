import type { PendingCall } from './antigravity-step-entries'

export const validChildren = (ids: unknown) =>
  ids === undefined ||
  (Array.isArray(ids) && ids.length <= 16 && ids.every((id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)))

/** turnError/turnInterrupted — the turn already shows that note (from a step or
 *  a hook), so it shows once. */
export type Cursor = {
  source?: string
  /** При повторном открытии можно заменить временные подписи вложений. */
  retryMedia?: boolean
  ordinal?: number
  input: number
  output: number
  parent: string | null
  calls?: PendingCall[]
  children?: string[]
  renderedFiles?: string[]
  finishedImages?: string[]
  turnError?: boolean
  turnInterrupted?: boolean
  gaps?: number[]
  costUsd?: number
  costInput?: number
  contextTokens?: number
  contextInput?: number
  title?: string
  thinkingExpanded?: boolean
  /** How many times agy's /rewind forked the conversation: the entries of a
   *  step index written again get new uuids. */
  branch?: number
  /** The original steps remain authoritative until the first divergence, even on reopen. */
  rewindUntil?: number
  /** The last bytes read before `input` (base64): a rewritten file of any
   *  length no longer has them there. */
  seal?: string
}
