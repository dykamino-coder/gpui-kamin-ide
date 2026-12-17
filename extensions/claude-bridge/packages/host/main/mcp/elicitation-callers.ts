// Which chat an MCP server's question belongs to. One server process serves
// every chat of this client and a server's `elicitation/create` names no tool
// call, so the question is attributed to the chat (tab) that has a tool call to
// that server in flight. The rule: exactly one tab with such a call is the
// asker; with none (the question came outside a chat's call) or with several
// tabs calling the same server it is ambiguous, and no chat is guessed.

interface Call {
  tabId: string
  toolName: string
}

const calls = new Set<Call>()
const watchers = new Set<() => void>()

/** Records a chat's tool call while it runs; the returned function ends it. */
export function trackToolCall(toolName: string, tabId: string | null | undefined): () => void {
  if (!tabId) return () => {}
  const call: Call = { tabId, toolName }
  calls.add(call)
  return () => {
    if (!calls.delete(call)) return
    for (const watch of [...watchers]) watch()
  }
}

export interface Caller {
  tabId: string
  /** Aborted when that tab has no tool call to the server left. */
  ended: AbortSignal
  /** Stops watching; call when the question is settled. */
  release(): void
}

/** The one tab with a call in flight to the server whose tools `serves`
 *  accepts, or undefined when there is no such tab or more than one. */
export function callerOf(serves: (toolName: string) => boolean): Caller | undefined {
  const tabs = new Set<string>()
  for (const call of calls) if (serves(call.toolName)) tabs.add(call.tabId)
  if (tabs.size !== 1) return undefined
  const tabId = tabs.values().next().value as string
  const controller = new AbortController()
  const watch = () => {
    for (const call of calls) if (call.tabId === tabId && serves(call.toolName)) return
    release()
    controller.abort(new Error('the tool call ended'))
  }
  const release = () => {
    watchers.delete(watch)
  }
  watchers.add(watch)
  return { tabId, ended: controller.signal, release }
}
