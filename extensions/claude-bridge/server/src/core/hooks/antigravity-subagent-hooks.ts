// Older batch invocations block until completion. AGY 1.5.30 returns a
// creation receipt first, then runs each child in a separate conversation.
import type { PtySession } from '../types/pty'
import { antigravitySubagents } from '../pty/antigravity-steps'
import { parentReply } from '../pty/antigravity-tool-gate'
import { AntigravityChildTranscript, conversationJournal, verifiedChildFile } from '../pty/antigravity-child-transcript'
import type { AntigravityTranscript } from '../pty/antigravity-transcript'
import { createdChild } from '../pty/antigravity-child'
import { runObservedLifecycle } from './bridge-lifecycle'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

interface Invocation {
  interrupted?: boolean
  /** Its final state is written: a later Stop of the child changes nothing. */
  ended?: boolean
  transcript?: AntigravityChildTranscript
  parent: string
  /** The session's own conversation: `parent`, or the root of the child that started this one. */
  root: string
  /** The invocation of the child that started this one, whose journal records its end. */
  up?: Invocation
  agents: Array<{ agentId: string; agentType: string }>
}
const sessions = new WeakMap<PtySession, Map<string, Invocation>>()
type Owner = { nativeId: string; transcript: Pick<AntigravityTranscript, 'childStopped'> }

// AGY can keep working after Esc, and its journal then records the child's
// calls as denied ("Parent turn interrupted"). The user's Stop ends the child
// in the chat at once: it is stopped, its later output is no result. The job
// stays known so its remaining calls are still refused.
export function interruptChildren(session: PtySession, owner: Owner | undefined) {
  const jobs = sessions.get(session)
  if (!jobs || !owner) return
  for (const [id, job] of jobs) {
    if (job.root !== owner.nativeId || job.interrupted) continue
    job.interrupted = true
    if (!id.startsWith('[')) end(session, owner, id, job)
  }
}

function end(session: PtySession, owner: Owner, child: string, job: Invocation) {
  job.ended = true
  finish(session, job)
  stopped(owner, child, job, 'stopped')
}

/** Each end goes into the journal of the conversation that started the child. */
function stopped(owner: Owner, child: string, job: Invocation, status: 'completed' | 'failed' | 'stopped') {
  if (job.up) job.up.transcript?.childStopped(child, status)
  else owner.transcript.childStopped(child, status)
}

export function childToolDecision(
  session: PtySession,
  owner: { nativeId: string; transcript: Pick<AntigravityTranscript, 'input'> },
  id: unknown,
  call: Record<string, unknown>,
) {
  if (typeof id !== 'string' || id === owner.nativeId) return
  const job = sessions.get(session)?.get(id)
  if (!job || job.root !== owner.nativeId) return
  if (job.interrupted) return { decision: 'deny', reason: 'Parent turn interrupted' }
  if (session.launchConfig?.permissionMode === 'plan' || job.agents[0]?.agentType === 'image-generator') return
  const reply = parentReply(call, job.parent)
  if (!reply) return
  try {
    const input = conversationJournal(owner.transcript.input, job.parent)
    if (verifiedChildFile(input, job.parent, id)) return reply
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
    const agents = subagents.map(({ typeName }, index) => ({
      agentId: subagents.length > 1 ? `${call.id}:${index}` : String(call.id),
      agentType: typeName,
    }))
    // A child's own call: the child's invocation is keyed by its conversation.
    const up = jobs.get(parent)
    keepLatest(jobs, key, { parent, root: up?.root ?? parent, ...(up && { up }), agents }, 1024)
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
  if (!jobs || !job || job.root !== owner?.nativeId) return
  if (event !== 'Stop' && event !== 'PreInvocation' && event !== 'PreToolUse' && event !== 'PostToolUse') return
  // A child created after the user's Stop ends at its first event.
  if (job.interrupted && !job.ended) end(session, owner, id, job)
  const transcript = (job.transcript ??= new AntigravityChildTranscript(
    owner.transcript,
    job.parent,
    id,
    job.agents[0]!.agentType,
    () => !!session.teardown,
  ))
  const reason = native.terminationReason
  const final = event === 'Stop' && (reason === 'ERROR' || reason === 'USER_CANCELED' || native.fullyIdle === true)
  transcript.update(final)
  if (!final) return
  jobs.delete(id)
  if (job.ended) return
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
  stopped(owner, id, job, reason === 'ERROR' ? 'failed' : reason === 'USER_CANCELED' ? 'stopped' : 'completed')
}
