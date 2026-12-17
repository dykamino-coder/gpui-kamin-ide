export function showCodexStatus(
  account: { checkFailed?: boolean; loggedIn?: boolean } | null | undefined,
  agent: { model?: string | null; reasoningEffort?: string | null },
  reply: (status: string) => void,
): void {
  const auth = !account || account.checkFailed ? 'unknown' : account.loggedIn ? 'signed in' : 'signed out'
  const status = `ChatGPT status · account: ${auth} · model: ${agent.model ?? 'default'} · next-turn effort: ${agent.reasoningEffort ?? 'engine default'}`
  reply(status)
}

export function interruptCodexInput(data: string, interrupt: () => Promise<unknown>, idle: () => void): boolean {
  if (!data.includes('\x03') && data !== '\x1b') return false
  void interrupt().catch(() => undefined)
  idle()
  return true
}
