// Which chat an MCP server's question belongs to. One server connection serves
// every chat of this client. What the server sends while it answers one request
// (the request's own HTTP stream, a stateless input round) is of the chat that
// sent it: the transport names it. On a shared stream (stdio, WebSocket, old
// SSE) `elicitation/create` names no tool call, so the question is of the chat
// (tab) whose tool call to that server is in flight. A chat whose call already
// waits for an answer does not ask again before it gets one. With no calling
// chat, or with several that could ask, no chat is guessed.

interface Call {
  tabId: string
  serverId: string
}

const calls = new Set<Call>()
const watchers = new Set<() => void>()
/** The calling chats with a question of that server open. */
const asking: Call[] = []

/** Records a chat's tool call while it runs; the returned function ends it. */
export function trackToolCall(serverId: string, tabId: string | null | undefined): () => void {
  if (!tabId) return () => {}
  const call: Call = { tabId, serverId }
  calls.add(call)
  return () => {
    if (!calls.delete(call)) return
    for (const watch of [...watchers]) watch()
  }
}

/** The chats with a tool call to this server in flight. */
export function callingTabs(serverId: string): string[] {
  return [...new Set([...calls].filter((call) => call.serverId === serverId).map((call) => call.tabId))]
}

export interface Caller {
  tabId: string
  /** Aborted when that tab has no tool call to the server left. */
  ended: AbortSignal
  /** Stops watching; call when the question is settled. */
  release(): void
}

/** The chat that asks, or undefined when it is not known. `known`: the chat
 *  whose request the server is answering. */
export function callerOf(serverId: string, known?: string | null): Caller | undefined {
  const tabs = callingTabs(serverId)
  const free = tabs.filter((tab) => !asking.some((one) => one.tabId === tab && one.serverId === serverId))
  const tabId = known || (tabs.length === 1 ? tabs[0] : free.length === 1 ? free[0] : undefined)
  if (!tabId) return undefined
  const question: Call = { tabId, serverId }
  asking.push(question)
  const controller = new AbortController()
  const watch = () => {
    if (callingTabs(serverId).includes(tabId)) return
    release()
    controller.abort(new Error('the tool call ended'))
  }
  const release = () => {
    watchers.delete(watch)
    const at = asking.indexOf(question)
    if (at >= 0) asking.splice(at, 1)
  }
  watchers.add(watch)
  return { tabId, ended: controller.signal, release }
}
