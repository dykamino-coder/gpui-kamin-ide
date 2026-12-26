// An agent's tool limit on ChatGPT, held where every child's call arrives.
// A codex role cannot change a child's tools (refs codex agent/role.rs), but
// codex names the calling thread in each MCP call (`_meta.threadId`) and
// `thread/read` names the role a child was spawned with. So Bridge checks the
// call against the limit of the child's role and of every agent above it: an
// agent a limited child starts is held to the same list. A call Bridge cannot
// place while a limit exists is refused, never run unchecked.
import type { PtySession } from '../types/pty'
import { roleToolLimits } from '../codex/agent-roles'
import type { ToolLimit } from '../engine/agent-tool-names'
import { codexBinding } from './codex-bindings'

const UNPLACED =
  'Bridge cannot tell which agent made this call, and an agent of this chat may use only some tools, so the call is refused.'

/** codex names the calling thread and its context window in each MCP call: `thread:number`,
 *  where the number grows with every compaction (refs codex session/mod.rs current_window_id). */
export function codexCallContext(params: unknown): string | undefined {
  const windowId = (params as { _meta?: { windowId?: unknown } } | null | undefined)?._meta?.windowId
  return typeof windowId === 'string' && windowId ? windowId : undefined
}

type Roles = Map<string, Promise<string | null>>
/** Roles do not change for a thread: one read each while the session lives. */
const sessionRoles = new WeakMap<PtySession, Roles>()

function roleOf(roles: Roles, read: (threadId: string) => Promise<unknown>, threadId: string): Promise<string | null> {
  let role = roles.get(threadId)
  if (!role) {
    role = read(threadId).then((answer) => {
      const value = (answer as { thread?: { agentRole?: unknown } } | undefined)?.thread?.agentRole
      return typeof value === 'string' && value ? value : null
    })
    // A failed read is not kept: the next call asks again.
    role.catch(() => roles.delete(threadId))
    roles.set(threadId, role)
  }
  return role
}

/** Why `tool` is outside `limit`, or undefined when it is inside. */
export function outsideLimit(limit: ToolLimit, role: string, tool: string): string | undefined {
  if (limit.deny.includes(tool)) return `The agent ${role} may not use ${tool}: its definition denies it.`
  if (limit.allow && !limit.allow.includes(tool))
    return `The agent ${role} may not use ${tool}: its definition allows only ${limit.allow.join(', ') || 'no tool'}.`
  return undefined
}

/** The reason this call is refused for the agent that made it, or undefined when it may run. */
export async function codexToolLimit(session: PtySession, tool: string, params: unknown): Promise<string | undefined> {
  const limits = roleToolLimits(session)
  if (!limits) return undefined
  const agent = codexBinding(session)?.agent
  const threadId = (params as { _meta?: { threadId?: unknown } } | null | undefined)?._meta?.threadId
  if (!agent || typeof threadId !== 'string' || !threadId) return UNPLACED
  const roles: Roles = sessionRoles.get(session) ?? new Map()
  sessionRoles.set(session, roles)
  const read = (id: string) => agent.host.rpc.request('thread/read', { threadId: id })
  try {
    // From the calling thread up to the chat's own, which no limit holds.
    for (
      let thread: string | undefined = threadId;
      thread !== agent.conversationId();
      thread = agent.subagents.parentOf(thread)
    ) {
      if (!thread) return UNPLACED
      const role = await roleOf(roles, read, thread)
      const limit = role ? limits.get(role) : undefined
      const refused = limit && outsideLimit(limit, role!, tool)
      if (refused) return refused
    }
  } catch {
    return UNPLACED
  }
  return undefined
}
