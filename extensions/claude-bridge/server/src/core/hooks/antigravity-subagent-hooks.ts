// Older batch invocations block until completion. AGY 1.5.30 returns a
// creation receipt first, then runs each child in a separate conversation.
import type { PtySession } from '../types/pty'
import { antigravitySubagents } from '../pty/antigravity-steps'
import { parentReply } from '../pty/antigravity-tool-gate'
import { AntigravityChildTranscript, verifiedChildFile } from '../pty/antigravity-child-transcript'
import type { AntigravityTranscript } from '../pty/antigravity-transcript'
import { createdChild } from '../pty/antigravity-child'
import { runObservedLifecycle } from './bridge-lifecycle'

interface Invocation {
  interrupted?: boolean
  transcript?: AntigravityChildTranscript
  parent: string
  agents: Array<{ agentId: string; agentType: string }>
}
const sessions = new WeakMap<PtySession, Map<string, Invocation>>()

// AGY can keep working after Esc. Stop accepting new calls, but retain the
// real lifecycle until the child itself reports a terminal state.
export function interruptChildren(session: PtySession, parent?: string) {
  const jobs = sessions.get(session)
  if (jobs && parent) for (const job of jobs.values()) if (job.parent === parent) job.interrupted = true
}

export function childToolDecision(
  session: PtySession,
  owner: { nativeId: string; transcript: Pick<AntigravityTranscript, 'input'> },
  id: unknown,
  call: Record<string, unknown>,
) {
  if (typeof id !== 'string' || id === owner.nativeId) return
  const job = sessions.get(session)?.get(id)
  if (!job || job.parent !== owner.nativeId) return
  if (job.interrupted) return { decision: 'deny', reason: 'Parent turn interrupted' }
  if (session.launchConfig?.permissionMode === 'plan' || job.agents[0]?.agentType === 'image-generator') return
  const reply = parentReply(call, job.parent)
  if (!reply) return
  try {
    if (verifiedChildFile(owner.transcript.input, job.parent, id)) return reply
  } catch {
    // An incomplete or unavailable journal cannot prove ownership.
  }
}

function finish(session: PtySession, job: Invocation) {
  for (const agent of job.agents) void runObservedLifecycle(session, { event: 'SubagentStop', ...agent })
}

export function observeAntigravitySubagents(
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
  answer: object | undefined,
): void {
  if (nativeEvent !== 'PreToolUse' && nativeEvent !== 'PostToolUse') return
  const call = native.toolCall as { id?: unknown; name?: unknown } | undefined
  if (call?.name !== 'invoke_subagent' || typeof call.id !== 'string' || !call.id) return
  const parent = String(native.conversationId ?? session.id)
  const key = JSON.stringify([parent, call.id])
  let jobs = sessions.get(session)
  if (nativeEvent === 'PreToolUse') {
    if ((answer as { decision?: unknown } | undefined)?.decision === 'deny' || jobs?.has(key)) return
    const subagents = antigravitySubagents(call)
    if (!subagents) return
    if (!jobs) sessions.set(session, (jobs = new Map()))
    if (jobs.size >= 1024) jobs.delete(jobs.keys().next().value!)
    const agents = subagents.map(({ typeName }, index) => ({
      agentId: subagents.length > 1 ? `${call.id}:${index}` : String(call.id),
      agentType: typeName,
    }))
    jobs.set(key, { parent, agents })
    for (const agent of agents) void runObservedLifecycle(session, { event: 'SubagentStart', ...agent })
    return
  }
  const job = jobs?.get(key)
  if (!jobs || !job) return
  jobs.delete(key)
  const child = !native.error && job.agents.length === 1 && createdChild(native.result)
  if (child && child !== parent && !jobs.has(child)) jobs.set(child, job)
  else finish(session, job)
}

// Stop reaches here only after user hooks have declined to continue the turn.
export function observeAntigravityChild(
  session: PtySession,
  native: Record<string, unknown>,
  owner:
    | {
        nativeId: string
        transcript: AntigravityTranscript
      }
    | undefined,
  event: string,
) {
  const id = native.conversationId
  if (typeof id !== 'string' || id === owner?.nativeId) return
  const jobs = sessions.get(session)
  const job = jobs?.get(id)
  if (!jobs || !job || job.parent !== owner?.nativeId) return
  if (event !== 'Stop' && event !== 'PreInvocation' && event !== 'PreToolUse' && event !== 'PostToolUse') return
  const transcript = (job.transcript ??= new AntigravityChildTranscript(
    owner.transcript,
    job.parent,
    id,
    job.agents[0]!.agentType,
  ))
  transcript.update(event === 'Stop')
  if (event !== 'Stop') return
  const reason = native.terminationReason
  if (reason !== 'ERROR' && reason !== 'USER_CANCELED' && native.fullyIdle !== true) return
  jobs.delete(id)
  finish(session, job)
  if (
    native.fullyIdle === true &&
    reason !== 'ERROR' &&
    reason !== 'USER_CANCELED' &&
    !job.interrupted &&
    !session.teardown &&
    session.engine === 'antigravity'
  ) {
    void runObservedLifecycle(session, {
      event: 'TeammateIdle',
      agentId: id,
      agentType: job.agents[0]!.agentType,
      teammateName: id,
      teamName: job.parent,
    })
  }
  owner.transcript.childStopped(
    id,
    reason === 'ERROR' ? 'failed' : reason === 'USER_CANCELED' ? 'stopped' : 'completed',
  )
}
