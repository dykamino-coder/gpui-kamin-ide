import { isCollaborationState } from '../../../../server/src/shared/collaboration'
import { historyPage, historyStatus } from '@kamin/bridge-client'
import { switchTimingFields } from '../../shared/engine-switch-timing'
import type { ServerMessage } from '../../shared/mcp-protocol'
import { SessionActivity } from './session-activity'
import { cacheReorderIfNeeded } from '../../shared/jsonl-cache-order'
import { isAgentEngine } from '../../shared/types'

import type { HandlerCtx } from '@kamin/bridge-client/host/handler-types'
export type { HandlerCtx } from '@kamin/bridge-client/host/handler-types'

const JSONL_CACHE_MAX = 20_000
/** Trim in blocks so the cost is amortised: once the cap is reached EVERY
 *  arriving batch would otherwise re-trim. */
const JSONL_CACHE_SLACK = 1_000

/** Drop the oldest entries BY FILE ORDER (`_ord`), not by arrival order.
 *
 *  This used to be `splice(0, over)` — drop from the front — which was correct
 *  only while arrival order matched file order. The replay now sends the CURRENT
 *  dialog first (newest turns first, so the chat paints where the user is
 *  looking), which puts the freshest entries at the FRONT: dropping from there
 *  would evict exactly the conversation in view, and the next renderer reload
 *  would replay old history with today's turns missing. */
export function trimJsonlCache(cached: { _ord?: number; _pos?: number }[]): void {
  const over = cached.length - JSONL_CACHE_MAX
  if (over < JSONL_CACHE_SLACK) return
  const order = cacheReorderIfNeeded(cached)
  if (!order) {
    cached.splice(0, over)
    return
  }
  const drop = new Uint8Array(cached.length)
  for (let i = 0; i < over; i++) drop[order[i]!] = 1
  let kept = 0
  for (let i = 0; i < cached.length; i++) if (!drop[i]) cached[kept++] = cached[i]!
  cached.length = kept
}

export function handleServerMessage(msg: ServerMessage, ctx: HandlerCtx): void {
  switch (msg.type) {
    case 'session:created': {
      ctx.resetReconnectAttempt()
      ctx.noteSessionCreated()
      // NOTE: do NOT send `{compacted:true}` here. session:created fires on
      // every reconnect/restart; renderer's appendJsonlEntries already
      // dedupes by uuid, so a replay of cached entries is a no-op when the
      // tab already has them. Sending compacted=true wiped the chat and
      // caused a visible flash before replay re-populated. Real CLI
      // compaction is handled server-side via jsonl:status compacted:true.
      ctx.window.webContents.send('jsonl-status', ctx.tabId, { status: 'searching' })
      // ConnectionManager intercepts both no-session and legacy not-found
      // replies before this successful-session path.
      ctx.noteIdentityConfirmed()
      const inputBytes = (msg as { inputBytes?: unknown }).inputBytes
      ctx.setState({
        status: 'authenticated',
        sessionId: msg.sessionId,
        ...(Number.isSafeInteger(inputBytes) && (inputBytes as number) > 0 ? { inputBytes: inputBytes as number } : {}),
      })
      const settingsDir = (msg as any).settingsDir
      if (settingsDir) ctx.setSettingsDir(settingsDir)
      const engine = isAgentEngine(msg.engine) ? msg.engine : undefined
      const engineNotice = typeof msg.engineNotice === 'string' && msg.engineNotice ? msg.engineNotice : undefined
      if (msg.effort || msg.model || engine || engineNotice) {
        ctx.window.webContents.send('session-restarted', ctx.tabId, {
          sessionId: msg.sessionId,
          effort: msg.effort,
          model: msg.model,
          ...(engine ? { engine } : {}),
          ...(engineNotice ? { engineNotice } : {}),
        })
      }
      // Engine first: switching engines resets engine-owned permission/collaboration
      // state, so the new engine's values must be recorded after the engine update.
      ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      ctx.notifySessionInfo(msg.effort, msg.model)
      ctx.notifyAuthenticated()
      break
    }

    // The CLI of a chat shown before it ran (session:created + cliPending)
    // started: its settings, engine and owner arrive now. The transcript the
    // chat already shows goes on; nothing is searched again.
    case 'session:started': {
      ctx.setState({ status: 'authenticated', sessionId: msg.sessionId })
      if (msg.settingsDir) ctx.setSettingsDir(msg.settingsDir)
      const engine = isAgentEngine(msg.engine) ? msg.engine : undefined
      ctx.window.webContents.send('session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        ...(engine ? { engine } : {}),
      })
      ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      ctx.notifySessionInfo(msg.effort, msg.model)
      break
    }

    case 'session:output': {
      const mark = ctx.markConsoleFrame?.(msg.total)
      if (mark === undefined) ctx.window.webContents.send('pty-output', ctx.tabId, msg.data)
      else ctx.window.webContents.send('pty-output', ctx.tabId, msg.data, mark)
      break
    }

    // Engine-level replies (not bound to the transcript): the user's main
    // agent, the GPT model list and the ChatGPT sign-in gate of a codex chat.
    case 'agent:preferences': {
      const { type: _type, ...data } = msg
      if (isAgentEngine(data.defaultEngine)) ctx.notifyAgentPreferences?.(data.defaultEngine)
      if (Array.isArray(data.engines)) ctx.noteEngines?.(data.engines.filter(info => isAgentEngine(info?.id)))
      ctx.window.webContents.send('agent-preferences', ctx.tabId, data)
      break
    }

    case 'codex:models': {
      const { type: _type, ...data } = msg
      ctx.window.webContents.send('codex-models', ctx.tabId, { ...data, models: Array.isArray(data.models) ? data.models : [] })
      break
    }

    case 'engine:models': {
      const { type: _type, ...data } = msg
      ctx.window.webContents.send('engine-models', ctx.tabId, {
        ...data,
        engine: isAgentEngine(data.engine) ? data.engine : null,
        models: Array.isArray(data.models) ? data.models : [],
      })
      break
    }

    case 'codex:auth': {
      const { type: _type, sessionId: _sessionId, ...data } = msg
      ctx.window.webContents.send('codex-auth', ctx.tabId, data)
      break
    }

    case 'session:exit':
      ctx.window.webContents.send('pty-exit', ctx.tabId, msg.code)
      ctx.setState({ status: 'disconnected' })
      // Break the ghost-resume blink BEFORE the reconnect: if this was a resume
      // that authenticated then died fast, drop the dead conversationId so the
      // next attempt starts fresh instead of re-resuming the same dead id.
      ctx.noteSessionExit()
      // Session ended — schedule reconnect so user can start a new session.
      if (!ctx.isIntentionallyDisconnected()) ctx.scheduleReconnect()
      break

    case 'session:error':
      if (msg.configurationRejected) {
        ctx.rejectConfiguration(msg.error)
        break
      }
      if (msg.fatal === false)
        ctx.window.webContents.send('session-restarted', ctx.tabId, { inPlace: true, engineNotice: msg.error })
      else {
        // The server says the same start would be refused again: keep the
        // reason on the tab instead of starting a session per retry.
        if (msg.retry === false) ctx.holdRefusal(msg.error)
        ctx.terminateSessionWithError(msg.error, msg.awaitClosed === true)
      }
      break

    case 'mcp:call':
      ctx.handleMcpCall(msg)
      break

    case 'hook:execute':
      ctx.handleHookExecute(msg)
      break

    case 'streaming:entry': {
      // Live MITM-proxy assistant entry. Forward immediately to renderer
      // (no batching — latency matters for word-by-word render). Renderer
      // dedups by message.id.
      const entry = (msg as any).entry
      if (entry) {
        // Background (warm-pool) tab: nobody renders its live stream — keep the
        // pipe free (the cached stub still replays on activation).
        const muted = !!ctx.isRendererMuted?.()
        ctx.streams?.set(entry, muted)
        if (!muted) ctx.window.webContents.send('streaming-entry', ctx.tabId, entry)
      }
      break
    }

    case 'streaming:delta': {
      // Incremental text/thinking append between boundary snapshots (new stream
      // protocol). Forward immediately — same latency rationale as entry.
      const d = msg as any
      // The client owns the live turn even with no renderer (or a muted tab).
      const muted = !!ctx.isRendererMuted?.()
      ctx.streams?.append(d, muted)
      if (muted) break
      ctx.window.webContents.send('streaming-delta', ctx.tabId, {
        msgId: d.msgId, blockIdx: d.blockIdx, appendText: d.appendText, kind: d.kind,
      })
      break
    }

    case 'streaming:status': {
      // Rate-limit (429) / overload (5xx) from the MITM proxy — the CLI is
      // retrying under the hood; surface it so the chat isn't silently stalled.
      ctx.window.webContents.send('streaming-status', ctx.tabId, {
        code: (msg as any).code,
        retryAfterMs: (msg as any).retryAfterMs,
      })
      break
    }

    case 'jsonl:entries': {
      const entries = (msg as any).entries as any[]
      // Cache entries for replay after renderer reload. Capped — long
      // sessions accumulate tens of thousands of records; without a ceiling
      // the main process holds them all in RAM forever and each renderer
      // reload replays the full backlog over IPC. 20000 covers the longest
      // realistic single-session conversation while keeping the cache
      // <50MB on assistant-heavy streams.
      ctx.pushJsonlCache(entries, (msg as any).replay === true)
      ctx.streams?.reconcile(entries)
      trimJsonlCache(ctx.getCachedJsonl())
      ctx.batcher.queueMain(entries)
      break
    }

    case 'jsonl:status': {
      // What the frame says about the replay, read by the client library (it
      // knows how older servers announce a replay start).
      const history = historyStatus(msg)
      const replayComplete = history.replayComplete
      const statusData = {
        status: (msg as any).status,
        filePath: (msg as any).filePath,
        error: (msg as any).error,
        compacted: (msg as any).compacted,
        replayComplete,
        // Live byte-progress of the historical replay → the renderer's "loading
        // history … N%". Transient like `compacted`: NOT cached below, or a
        // renderer reload would replay a frozen bar at whatever % it last saw.
        replayProgress: (msg as any).replayProgress,
      }
      // The transcript's identity, handed over at replay-complete. It is what
      // lets a local mirror prove, on the next launch, that its copy is still a
      // prefix of the server's file rather than of one that has been rewritten.
      if (history.fileHead) ctx.noteTranscriptFingerprint(history.fileHead)
      // C17: settle-окно idle-трекера держится до конца реплея — фикс. 4с не
      // хватало крупным сессиям, и stale-блип тостил «finished».
      if (statusData.replayComplete) ctx.noteReplayCompleteForIdle()
      // On compaction, clear cached entries (new JSONL file). Also drop any
      // in-flight batch — those entries belong to the pre-compact file. The
      // mirror goes too: a compacted file is a DIFFERENT file, and extending
      // the old copy would splice the new conversation onto the old one.
      if (statusData.compacted) {
        ctx.clearJsonlCache()
        ctx.batcher.clear()
        ctx.resetTranscriptMirror()
        ctx.setSegmentIndex(null) // stale: the compacted file is a new conversation
      }
      // The authoritative compact-segment index, built server-side from the full
      // transcript and delivered with replayComplete. Cache it (for an on-demand
      // re-request) and push it straight to the strip on its own channel — the
      // client no longer computes this from its bounded local mirror.
      const segmentIndex = history.segmentIndex
      if (segmentIndex) {
        ctx.setSegmentIndex(segmentIndex)
        ctx.window.webContents.send('jsonl:boundaries-result', ctx.tabId, segmentIndex)
      }
      // Flush pending batched entries BEFORE forwarding a transition-
      // marking status — otherwise `replayComplete` arrives in the renderer
      // ahead of the straggling replay entries batched behind the timer,
      // and the renderer treats those historical entries as live.
      if (statusData.replayComplete || statusData.compacted) {
        ctx.batcher.flushMain()
        ctx.batcher.flushSubagent()
      }
      // NEVER cache `compacted`. It is a one-shot EVENT — "the CLI just switched
      // to a new transcript file, drop what you have" — not a state to replay.
      // Cached, it became a self-sustaining wipe loop: replayJsonlToRenderer
      // sends entries and then re-emits this status LAST, so the webview wiped
      // the store the replay had just filled; the 2.5s watchdog saw an empty
      // store and asked for another replay; repeat forever. That is the reported
      // "switch to another session, come back, and everything's cleared".
      // It never self-healed because the only recovery the webview has is the
      // very call that re-triggers the wipe — and the flag never cleared on its
      // own, since a replay that aborts (reap / reattach / next switchToFile)
      // returns without ever sending the `replayComplete` that would replace it.
      const { compacted: _oneShot, replayProgress: _transient, ...cacheableStatus } = statusData
      // A reveal replays this cached lifecycle state after the cached rows.
      // Replacing it with index/progress metadata would strand the new renderer
      // without the completion (or reset a replay still being assembled).
      if (statusData.status !== 'watching' || replayComplete !== undefined) {
        ctx.setCachedJsonlStatus(cacheableStatus)
      }
      ctx.window.webContents.send('jsonl-status', ctx.tabId, statusData)
      break
    }

    case 'jsonl:segment-response': {
      // An older page extends the window upward; an archived segment goes to the
      // renderer's "view an old conversation" channel (@kamin/bridge-client).
      const answer = historyPage(msg)
      if (answer.kind === 'older') ctx.window.webContents.send('jsonl:older-page', ctx.tabId, answer.page)
      else ctx.window.webContents.send('jsonl:segment-page', ctx.tabId, answer.page)
      break
    }

    case 'jsonl:subagent-entries': {
      const agentName = (msg as any).agentName as string
      const agentId = (msg as any).agentId as string | undefined
      const subEntries = (msg as any).entries as any[]
      // One revision per WS frame. IPC may split or coalesce frames and
      // snapshots may slice off the first record, so retain it on each row.
      const revision = subEntries[0]?._agentRev
      if (typeof revision === 'string') {
        for (let i = 1; i < subEntries.length; i++) subEntries[i]._agentRev = revision
      }
      // Cache subagent entries by agentId (unique per file) to avoid
      // collisions when multiple agents have the same name (e.g. two bobs
      // in different teams).
      const cacheKey = agentId || agentName
      ctx.pushSubagentCache(cacheKey, agentName, agentId, subEntries)
      ctx.batcher.queueSubagent(cacheKey, agentName, agentId, subEntries)
      break
    }

    case 'jsonl:download-response':
      ctx.resolveDownload(msg as any)
      break

    // Chunked transfer for a big transcript. One 36MB frame meant one huge
    // stringify on the server and one huge parse here, with nothing to report
    // in between — the UI could only spin. Chunks make the progress real.
    case 'jsonl:download-begin':
      ctx.beginDownload(msg as any)
      break

    case 'jsonl:download-chunk':
      ctx.appendDownloadChunk(msg as any)
      break

    case 'jsonl:download-end':
      ctx.endDownload(msg as any)
      break

    case 'elicitation:request': {
      const requestId = (msg as any).requestId as string
      const toolName = (msg as any).toolName as string
      const message = (msg as any).message as string
      ctx.window.webContents.send('elicitation-request', ctx.tabId, {
        requestId, toolName, message,
        requestedSchema: (msg as any).requestedSchema,
        ...((msg as any).permission ? { permission: (msg as any).permission } : {}),
      })
      ctx.notifyElicitationRequest({ requestId, toolName, message })
      break
    }

    case 'elicitation:resolved': {
      const requestId = (msg as any).requestId
      if (typeof requestId === 'string') ctx.settleElicitation(requestId)
      break
    }

    case 'session:agent-spawned':
      ctx.window.webContents.send('agent-spawned', ctx.tabId, {
        parentSessionId: (msg as any).parentSessionId,
        childSessionId: (msg as any).childSessionId,
        agentName: (msg as any).agentName,
        description: (msg as any).description,
      })
      break

    case 'session:usage': {
      // Live limits / context fill parsed server-side from the CLI status
      // line (session-statusline.ts). Forwarded as-is to the chat webview.
      const usage = (msg as any).usage
      if (usage && typeof usage === 'object') {
        ctx.noteUsage(usage)
        ctx.window.webContents.send('session:usage', ctx.tabId, usage)
      }
      break
    }

    case 'session:title': {
      const title = (msg as any).title as string
      if (title) {
        ctx.window.webContents.send('session:title', ctx.tabId, title)
        ctx.notifySessionTitle(title)
      }
      break
    }

    case 'session:conversation-id': {
      const conversationId = (msg as any).conversationId as string
      if (conversationId && ctx.setConversationId(conversationId, msg.revision, msg.sessionId)) {
        ctx.notifyConversationId(conversationId, typeof msg.continues === 'string' ? msg.continues : undefined)
      }
      break
    }

    case 'session:tree-update':
      ctx.notifyTreeUpdate((msg as any).tree)
      break

    case 'session:submission':
      ctx.window.webContents.send('session:submission', ctx.tabId, msg)
      break

    case 'session:activity': {
      const activity = (ctx.activity ??= new SessionActivity()).read(msg)
      ctx.window.webContents.send('session:activity', ctx.tabId, activity)
      if (activity.hibernation || typeof msg.isWorking !== 'boolean') break
      ctx.trackActivityForIdle(activity.rawTitle, msg.isWorking, activity.hookDriven)
      ctx.notifyActivity(msg.isWorking, activity.hookDriven)
      break
    }

    case 'session:claude-permissions': {
      if (typeof msg.sessionId !== 'string' || !Array.isArray(msg.available)) break
      const { available, selected, requested, reason } = msg
      ctx.noteClaudePermissions?.({
        available: available.filter((mode): mode is string => typeof mode === 'string'),
        selected: typeof selected === 'string' ? selected : undefined,
        requested: typeof requested === 'string' ? requested : undefined,
        reason: typeof reason === 'string' ? reason : undefined,
      }, msg.sessionId)
      ctx.notifySessionInfo()
      break
    }

    case 'session:delete-result': {
      if (typeof msg.conversationId !== 'string') break
      ctx.settleDeletion?.(msg.conversationId, msg.ok === true, typeof msg.error === 'string' ? msg.error : undefined)
      break
    }

    case 'session:codex-collaboration':
      if (typeof msg.sessionId !== 'string' || !msg.sessionId || !isCollaborationState(msg.codexCollaboration)) break
      ctx.noteCollaboration?.(msg.codexCollaboration)
      ctx.notifySessionInfo()
      break

    case 'session:model-changed':
      // Горячая смена модели (/model в живой PTY): sessionId прежний, реплей
      // и JSONL-кэш НЕ трогаем — обновляем только UI-плашки.
      ctx.window.webContents.send('session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        // PTY не перезапускался — консоль чистить нечего. Признак несёт
        // сервер; его отсутствие (сервер старого образца) читается как
        // настоящий перезапуск, то есть прежнее поведение (INC-2026-0053).
        inPlace: msg.inPlace === true,
      })
      ctx.notifySessionInfo(msg.effort, msg.model)
      break

    case 'session:restarted': {
      ctx.resetReconnectAttempt()
      ctx.clearJsonlCache()
      ctx.setState({ status: 'authenticated', sessionId: msg.sessionId })
      // An engine switch keeps the chat: the tab now runs the other engine.
      const engine = isAgentEngine(msg.engine) ? msg.engine : undefined
      ctx.window.webContents.send('session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        ...(engine ? { engine } : {}),
        ...switchTimingFields(msg.engineSwitch),
        ...(msg.engineNotice ? { engineNotice: msg.engineNotice } : {}),
      })
      if (engine) ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      if (msg.engineSwitch) ctx.settleEngineSwitch?.(true)
      ctx.notifySessionInfo(msg.effort, msg.model)
      break
    }

    case 'session:engine-switch-failed':
      // Nothing restarted: the tab stays on its engine and model, and the
      // reason reaches the user (the chat panel shows engineNotice as a toast).
      ctx.settleEngineSwitch?.(false)
      ctx.window.webContents.send('session-restarted', ctx.tabId, {
        inPlace: true,
        engineNotice: `Could not switch the agent: ${msg.error}`,
      })
      break
  }
}
