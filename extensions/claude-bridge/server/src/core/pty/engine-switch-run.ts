// One engine switch, once the chat's identity is held (engine-switch.ts): the
// joining engine gets the conversation while the leaving one still works, the
// manifest moves, the leaving engine stops and its last records follow.
import type { WebSocket as WS } from 'ws'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import { infoLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import type { NativeDeliveryTimings } from '../conversation/continuation'
import { commitSwitch, stageSwitchLog } from '../conversation/switch-commit'
import { deliverOpened } from '../conversation/switch-delivery'
import { deliverSwitchTail, switchTailHasTurns } from '../conversation/switch-tail'
import { discardSeeded } from '../conversation/switch-seed'
import { engineEffortIn, startSegmentPump } from '../conversation/running-segment'
import { planSwitch } from '../conversation/switch-plan'
import { resumeLostInPlan } from '../conversation/switch-resume'
import { activeSegment, type ConversationManifest } from '../conversation/manifest'
import { withWorkspaceAttachments } from './conversation-media'
import { nativeStoreFree } from './conversation-sync'
import { engineDriver } from './engine-drivers'
import { handOverChat } from './engine-switch-finish'
import { switchedEffort } from './engine-switch-launch'
import { SwitchTarget } from './engine-switch-target'
import type { holdConversationIdentity } from './session-conversation-identity'
import type { RetiredSubmissions } from './session-exit-queue'
import { sendToClient } from './session-io'
import { replayStreams } from './stream-delivery'
import { holdSessionPublication } from './session-publication'
import { retireSwitchedSession } from './session-retire'
import { destroySession } from './session-teardown'

export interface EngineSwitchResult {
  session: PtySession
  /** Non-overlapping wall times up to publication of the replacement session. */
  timings: NativeDeliveryTimings & {
    prepareMs: number
    startMs: number
    deliveryMs: number
    settleMs: number
    retireMs: number
    tailMs: number
    finishMs: number
    totalMs: number
  }
  /** History the joining engine gets with its first turn (UTF-8 bytes). */
  contextBytes: number
  /** The joining watcher went on from the records the client shows (session:restarted.historyKept). */
  historyKept: boolean
  engineNotice?: string
  /** The leaving CLI's queue: `moved` goes to the joining engine, `returned`
   *  back to the user (CliSubmissions.retire). */
  carried: RetiredSubmissions
}

export interface EngineSwitchStep {
  /** The chat's identity is published by the switch's outcome only. */
  identity: ReturnType<typeof holdConversationIdentity>
  settle(interrupt: boolean): Promise<{ file: string; nativeEnd: number } | undefined>
  old: PtySession
  known: ConversationManifest | null
  fromEngine: AgentEngineId
  sessionsDir: string
  target: { engine: AgentEngineId; model: string | null }
  ws: WS
  userName: string
  tokenId: string
  t0: number
  /** The client keeps the chat it shows across the switch. */
  keepHistory: boolean
}

const EXITED = 'The target engine exited before accepting the conversation. The current engine is still running.'

export async function runEngineSwitch(step: EngineSwitchStep): Promise<EngineSwitchResult> {
  const { old, known, fromEngine, target: chosen, ws, userName, tokenId, t0 } = step
  const driver = withWorkspaceAttachments(engineDriver(chosen.engine), old)
  const { continuation } = driver
  const plan = await planSwitch({
    manifest: known,
    sessionsDir: step.sessionsDir,
    from: {
      engine: fromEngine,
      nativeId: known ? activeSegment(known).nativeId : old.cliConversationId,
      settingsDir: old.settingsDir,
      model: old.model ?? null,
      effort: old.effort ?? null,
      cwd: old.cwd,
    },
    target: chosen,
    driver,
    // The joining engine's own earlier session may still be stopping (a quick switch back): one writer at a time.
    storeFree: nativeStoreFree,
  })
  // Round boundaries relative to a single origin so short phases still sum to totalMs.
  let elapsed = 0
  const lap = () => {
    const previous = elapsed
    elapsed = Math.round(performance.now() - t0)
    return elapsed - previous
  }
  const spent = { prepareMs: lap(), startMs: 0, deliveryMs: 0, settleMs: 0, retireMs: 0, tailMs: 0 }
  const target = await SwitchTarget.open({
    old,
    plan,
    driver,
    ...chosen,
    // An engine that ran in this chat starts on its own last level (an Antigravity level must not become
    // Claude's); an engine new to the chat takes the level the chat shows.
    effort: engineEffortIn(known, chosen.engine) ?? switchedEffort(old.effort, chosen.engine),
    ws,
    userName,
    tokenId,
  })
  spent.startMs = lap()
  const progress = (name: 'handover' | 'stopping' | 'finishing') =>
    sendToClient(ws, { type: 'session:engine-switch-progress', step: name })
  progress('handover')
  let publication: ReturnType<typeof holdSessionPublication> | undefined
  let engineNotice: string | undefined
  let sourceStopped = false
  const deliveryTimings: NativeDeliveryTimings = {}
  if (plan) plan.deliveryTimings = deliveryTimings
  // What the client has shown: from the hold on, the leaving engine's frames never reach it.
  const shownEnd = old.jsonlWatcher?.historyEnd?.()
  try {
    publication = holdSessionPublication(old.id)
    // The engine started a new session instead of its earlier one: that one gets the whole conversation.
    if (plan?.segment.nativeId && (target.session.resumeNotFound || target.session.resumedOnFreshThread)) {
      await discardSeeded(plan, continuation)
      await resumeLostInPlan(plan, 'native_session_lost', continuation)
      target.session.resumeNotFound = false
      target.session.resumedOnFreshThread = false
    }
    // One writer per journal: close the prepared target to append, reopen it after both deliveries.
    const transcript = await step.settle(false)
    if (plan && transcript) plan.from.transcript = transcript
    const restartTarget = !!plan && continuation?.openWrite === 'restart' && (await switchTailHasTurns(plan))
    if (restartTarget) await target.close()
    if (plan) await deliverOpened(plan, continuation, target.nativeId)
    target.requireDelivery()
    if (!restartTarget && !target.running) throw new Error(EXITED)
    // Freeze publication, not generation: a failed late delivery leaves the source's turn intact.
    if (plan) {
      await target.refresh()
      await stageSwitchLog(plan)
      await deliverSwitchTail(plan, continuation, target.nativeId)
    }
    target.requireDelivery()
    if (target.closed) await target.reopen()
    if (!target.running) throw new Error(EXITED)
    spent.deliveryMs = lap()
    if (plan) delete plan.deliveryTimings
    publication.seal()
    // Persist the accepted target before interrupting a working source (a failed replace rolls back).
    if (plan) {
      target.committed = commitSwitch(plan)
      if (!known) {
        old.conversation = plan.ref
        old.segmentPump = startSegmentPump(plan.ref, undefined, target.committed.active - 1) ?? undefined
      }
      plan.existing = true
    }
    const working = () => Boolean(engineDriver(fromEngine).switchTurn?.working(old))
    const wasWorking = working()
    progress('stopping')
    await step.settle(true)
    old.segmentPump?.flush()
    old.isRestarting = true
    // Always wait for the leaving CLI to exit and complete its final segment
    // pump flush BEFORE deliverSwitchTail / attachTranscript so late native
    // writes can never land in the new engine's segment. With no turn in flight
    // (idle, or its interruption settled) one that ignores the stop request is
    // killed after IDLE_KILL_ESCALATE_MS, not after the longer KILL_ESCALATE_MS.
    spent.settleMs = lap()
    await retireSwitchedSession(old, { idle: !wasWorking || !working() })
    spent.retireMs = lap()
    sourceStopped = true
    progress('finishing')
    if (plan) {
      await target.refresh()
      if (continuation?.openWrite === 'restart' && (await switchTailHasTurns(plan, true)) && !target.closed)
        await target.close()
      await deliverSwitchTail(plan, continuation, target.nativeId, true, true)
      if (target.closed) await target.reopen()
      spent.tailMs = lap()
      if (!known) engineDriver(fromEngine).conversationAssigned?.(old, plan.ref.id)
    }
    publication.finish(true)
  } catch (err) {
    if (!target.committed) {
      // No session:closed / exit on the shared socket: the leaving engine still owns it, untouched.
      target.session.isRestarting = true
      destroySession(target.session.id, 'engine_switch')
      publication?.finish(false)
      // Deferred writes replay through the socket guards and can be dropped.
      replayStreams(old)
      return target.discard(err)
    }
    engineNotice = await target.keepPending(err)
    publication?.finish(true)
  }
  const { session, committed } = target
  const { carried, historyKept } = handOverChat({
    old,
    session,
    ws,
    plan,
    known,
    committed,
    keepHistory: step.keepHistory,
    shownEnd,
    sourceStopped,
  })
  const timings = { ...deliveryTimings, ...spent, finishMs: lap(), totalMs: elapsed }
  const contextBytes = plan?.segment.contextBytes ?? 0
  infoLog('Engine switched', {
    from: fromEngine,
    to: chosen.engine,
    conversation: plan?.ref.id ?? null,
    contextBytes,
    ...(plan ? { continuation: plan.continuation } : {}),
    ...timings,
  })
  if (plan)
    lifecycleLog('engine_continue', {
      conversationId: plan.ref.id,
      engine: chosen.engine,
      continuation: plan.continuation.session,
      delivery: plan.continuation.delivery,
      ...(plan.continuation.reason ? { fallback: plan.continuation.reason } : {}),
      bytes: contextBytes,
    })
  step.identity.finish(session)
  return { session, timings, contextBytes, carried, ...(engineNotice ? { engineNotice } : {}), historyKept }
}
