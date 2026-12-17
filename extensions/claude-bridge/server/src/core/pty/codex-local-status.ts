export function showCodexStatus(
  account: { checkFailed?: boolean; loggedIn?: boolean } | undefined,
  agent: { model?: string; reasoningEffort?: string },
  reply: (status: string) => void,
): void {
  const auth = !account || account.checkFailed ? 'unknown' : account.loggedIn ? 'signed in' : 'signed out'
  const status = `ChatGPT status · account: ${auth} · model: ${agent.model ?? 'default'} · next-turn effort: ${agent.reasoningEffort ?? 'engine default'}`
  reply(status)
}
