/** Shared by the host ring and the Customize panel. */
export const LOG_CAPACITY = 500

export interface LogEntry {
  /** Absent on hosts predating sequenced log snapshots. */
  seq?: number
  ts: number
  level: 'error' | 'warn' | 'info'
  source: string
  message: string
  stack?: string
}

/** A tab incident and a server lifecycle record must match across restarts
 *  without either log carrying the conversation id (INC-2026-0070). */
export function conversationRefs(
  createHash: (algorithm: 'sha256') => { update(data: string): { digest(encoding: 'hex'): string } },
) {
  return (id: string) => createHash('sha256').update(`kamin-conversation-ref-v1:${id}`).digest('hex').slice(0, 12)
}
