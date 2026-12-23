import { warnLog } from '../logging'
export function showCodexStatus(
  account: { checkFailed?: boolean; loggedIn?: boolean } | null | undefined,
  agent: { model?: string | null; reasoningEffort?: string | null },
  reply: (status: string) => void,
): void {
  const auth = !account || account.checkFailed ? 'unknown' : account.loggedIn ? 'signed in' : 'signed out'
  const status = `ChatGPT status · account: ${auth} · model: ${agent.model ?? 'default'} · next-turn effort: ${agent.reasoningEffort ?? 'engine default'}`
  reply(status)
}

/** The user's stop has no reply to carry a failure. */
export function interruptOrLog(interrupt: () => Promise<unknown>): void {
  void interrupt().catch((error) => warnLog('Interrupting ChatGPT failed', { err: String(error) }))
}

export function interruptCodexInput(data: string, interrupt: () => Promise<unknown>, idle: () => void): boolean {
  if (!data.includes('\x03') && data !== '\x1b') return false
  interruptOrLog(interrupt)
  idle()
  return true
}
