// The joining engine's session while a switch prepares it. It opens beside the
// leaving one. A native journal takes one writer at a time, so an engine that
// must be stopped for an append is closed and opened again around it.
import type { WebSocket as WS } from 'ws'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession, SessionConfig } from '../types/pty'
import { warnLog } from '../logging'
import type { commitSwitch } from '../conversation/switch-commit'
import { deliverOpened } from '../conversation/switch-delivery'
import { discardSeeded } from '../conversation/switch-seed'
import { type planSwitch, publishHistoryBoundary, refreshSwitchContext } from '../conversation/switch-plan'
import { saveManifest } from '../conversation/manifest'
import { sessionClosing } from '../hooks/session-end'
import type { EngineDriver } from './engine-driver'
import { engineDriver } from './engine-drivers'
import { engineSwitchLaunchContext } from './engine-switch-launch'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { createSession } from './session-create'
import { rejectPendingForSession } from './session-mcp-call'
import { sessions } from './session-registry'
import { killPtyAndWait } from './session-stop'
import type { SwitchSource } from './switch-source'

export type SwitchPlan = Awaited<ReturnType<typeof planSwitch>>

interface TargetOptions {
  source: SwitchSource
  plan: SwitchPlan
  driver: EngineDriver
  engine: AgentEngineId
  model: string | null
  effort: string | undefined
  ws: WS
  userName: string
  tokenId: string
}

export class SwitchTarget {
  /** The session is stopped; its native journal may be written. */
  closed = false
  /** The manifest once the conversation has moved to this engine. */
  committed: ReturnType<typeof commitSwitch> | null = null

  private constructor(
    private readonly options: TargetOptions,
    public session: PtySession,
  ) {}

  /** A native session made for this switch goes with it when the switch fails. */
  static async open(options: TargetOptions): Promise<SwitchTarget> {
    try {
      requireDelivery(options)
    } catch (error) {
      return discard(options, error)
    }
    return new SwitchTarget(options, await openSession(options))
  }

  discard(error: unknown): Promise<never> {
    return discard(this.options, error)
  }

  requireDelivery(): void {
    requireDelivery(this.options)
  }

  /** Whether the opened session is still the running one. */
  get running(): boolean {
    return this.registered && this.session.state === 'running'
  }

  get registered(): boolean {
    return sessions.get(this.session.id) === this.session
  }

  get nativeId(): string | null {
    return engineDriver(this.options.engine).openedNativeId?.(this.session) ?? null
  }

  async close(): Promise<void> {
    const { session } = this
    const idle = this.options.driver.switchTurn?.working(session) === false
    session.isRestarting = true
    sessionClosing(session, 'restart')
    session.outputDebounce?.dispose()
    session.jsonlWatcher?.stop()
    session.statusLineWatcher?.stop()
    if (session.streamingProxy) await session.streamingProxy.stop()
    await killPtyAndWait(session, { idle })
    session.segmentPump?.stop()
    rejectPendingForSession(session.id, 'Preparing native continuation')
    closeToolNotificationStream(session.id)
    sessions.delete(session.id)
    this.closed = true
  }

  async reopen(): Promise<void> {
    const { ws, userName, tokenId, source } = this.options
    const prepared = this.session
    const { nativeId } = this
    if (!nativeId) throw new Error('The target engine did not identify its native session')
    this.session = await createSession(ws, userName, tokenId, {
      ...prepared.launchConfig,
      carryRegistrations: prepared,
      replaces: source.chat, // Needed only while it opens; the saved launch does not keep the owner.
      segmentStart: { settingsDir: prepared.settingsDir, resume: nativeId },
      resumeConversationId: nativeId,
      reuseSettingsDir: prepared.settingsDir,
      deferTranscript: true,
    })
    if (this.session.resumeNotFound || this.session.resumedOnFreshThread)
      throw new Error('The target engine could not reopen its prepared native session')
    this.closed = false
  }

  /** Take in what the conversation gained since the plan, in a new native
   *  session when the prepared one cannot. */
  async refresh(): Promise<void> {
    const { plan, driver } = this.options
    if (!plan) return
    const previous = await refreshSwitchContext(plan, driver)
    if (!previous) return
    if (!this.closed) await this.close()
    await discardSeeded(previous, driver.continuation)
    this.session = await openSession(this.options)
    this.closed = false
    if (driver.continuation?.openWrite === 'restart') await this.close()
    await deliverOpened(plan, driver.continuation, this.nativeId)
    this.requireDelivery()
    const { committed } = this
    if (!committed) return
    plan.segment.logStart = committed.segments[committed.active]!.logStart
    committed.segments[committed.active] = plan.segment
    publishHistoryBoundary(plan)
    saveManifest(committed)
  }

  /** The last delivery failed after the conversation moved here. The target
   *  owns its durable segment: the rest stays pending, and the notice says so;
   *  it is never replaced with a hidden user turn. */
  async keepPending(failure: unknown): Promise<string> {
    const { source, plan } = this.options
    const sessionId = source.chat.id
    let notice = `Native continuation is pending; sending is paused: ${String(failure)}`
    warnLog('Engine switch: final native delivery pending', { sessionId, error: String(failure) })
    const { committed } = this
    if (plan && committed) {
      plan.segment.nativeDelivery ??= { from: plan.segment.syncedTo ?? 0 }
      try {
        committed.segments[committed.active] = plan.segment
        saveManifest(committed)
      } catch (error) {
        warnLog('Engine switch: pending delivery could not be persisted', { sessionId, error: String(error) })
      }
    }
    if (!this.registered) {
      try {
        await this.reopen()
      } catch (error) {
        this.session.state = 'exited'
        notice += ` Reopening the native session failed: ${String(error)}`
      }
    }
    return notice
  }
}

async function discard({ plan, driver }: TargetOptions, error: unknown): Promise<never> {
  if (plan) await discardSeeded(plan, driver.continuation)
  throw error
}

function requireDelivery({ plan, source }: TargetOptions): void {
  const reason = plan?.continuation.reason
  if (reason === 'native_sync_failed' || reason === 'native_seed_failed' || reason === 'no_native_sync')
    throw new Error(`The target engine could not accept the conversation. ${source.unchanged}`)
}

function openSession(options: TargetOptions): Promise<PtySession> {
  const { source, plan, engine, model, effort } = options
  const { chat } = source
  const config: SessionConfig = {
    // The chat's launch context (instructions, thinking display, mirror, sub-agent placement) belongs to the
    // chat: the joining engine starts with it, like a wake or restart.
    ...engineSwitchLaunchContext(chat.launchConfig),
    carryRegistrations: chat,
    replaces: chat,
    cwd: chat.cwd,
    cols: 120,
    rows: 40,
    engine,
    ...(model ? { model } : {}),
    // The chat keeps the effort the user sees: the joining engine runs on it.
    ...(effort ? { effort } : {}),
    ...(plan
      ? {
          conversation: plan.ref,
          segmentStart: {
            settingsDir: plan.segment.settingsDir,
            ...(plan.segment.nativeId ? { resume: plan.segment.nativeId } : {}),
          },
          deferTranscript: true,
        }
      : {}),
    bearerHash: chat.bearerHash,
    protocolVersion: chat.streamProtocol ?? 0,
    host: chat.host,
  }
  return createSession(options.ws, options.userName, options.tokenId, config).catch((error: unknown) =>
    discard(options, error),
  )
}
