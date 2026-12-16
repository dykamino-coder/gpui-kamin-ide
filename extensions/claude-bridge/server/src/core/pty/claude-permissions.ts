// The interactive CLI owns its permission mode. Report actual launch arguments
// until a native observation arrives; retain explicit choices across cold resume.
import fs from 'node:fs'
import path from 'node:path'
import type { PtySession } from '../types/pty'
import { isClaudeMode, retainModeSelection, selectableClaudeModes, type ClaudeMode } from './permission-selections'
export {
  forgetClaudeMode,
  isClaudeMode,
  restoredClaudeMode,
  selectableClaudeModes,
  type ClaudeMode,
} from './permission-selections'
import { sessionCliControl } from './session-cli-control'
import { sendToClient } from './session-io'
import { activeSegment, loadManifest } from '../conversation/manifest'
import { nativeTranscriptPath, slugDirOf } from '../conversation/conversation'
import type { HookInputPayload } from '../hooks/types'
import { modeChangeIdle, publishEngineModes } from './permission-modes'
import { engineDriver } from './engine-drivers'
import { engineOrLegacy } from '../engine/engines'
import { notePlanMode } from './plan-approval'

const observed = new WeakMap<PtySession, { mode: string; id: string }>()
// Capture actual launch arguments once; launchConfig later holds pending requests.
const launched = new WeakMap<PtySession, string>()
/** Processes whose launch put Bypass in the CLI's own mode cycle. */
const bypassLaunched = new WeakSet<PtySession>()
export function noteLaunchedClaudeMode(session: PtySession, args?: readonly string[]): void {
  const previous = observed.get(session)?.mode ?? launched.get(session)
  let mode = session.launchConfig?.claudePermissionMode ?? 'bypassPermissions'
  const bypass = args
    ? args.some((arg) => /^--(allow-)?dangerously-skip-permissions$/.test(arg))
    : mode === 'bypassPermissions'
  if (bypass) bypassLaunched.add(session)
  else bypassLaunched.delete(session)
  if (args) {
    // The effective mode is the last permission flag the CLI receives, including
    // a --permission-mode from extra arguments after the default bypass flag.
    mode = 'default'
    const flag = '--permission-mode'
    args.forEach((arg, i) => {
      const value = arg === flag ? args[i + 1] : arg.startsWith(`${flag}=`) ? arg.slice(flag.length + 1) : undefined
      if (arg === '--dangerously-skip-permissions') mode = 'bypassPermissions'
      else if (isClaudeMode(value)) mode = value
    })
  }
  launched.set(session, mode)
  // The mode menu enters Plan by relaunching the CLI in it: the mode it left
  // is the one an approved plan returns to, as when the CLI reports the change.
  notePlanMode(session, previous, mode)
}

/** Bridge answered a plan approval with this mode: the chat shows it at once,
 *  not only after the CLI's next hook reports it. */
export function noteClaudeModeSet(session: PtySession, payload: HookInputPayload, mode: string): void {
  observeClaudePermission(session, { ...payload, permission_mode: mode })
}
/** The mode Claude was started with (its launch arguments). */
export function launchedClaudeMode(session: PtySession): string | undefined {
  return launched.get(session)
}
export const claudeBypassLaunched = (session: PtySession): boolean => bypassLaunched.has(session)
/** The CLI's screen shows `mode` for the running conversation (claude-mode-switch.ts). */
export function noteClaudeScreenMode(session: PtySession, mode: string): void {
  if (session.teardown || session.isSubAgent || observedClaudeMode(session) === mode) return
  const id =
    (session.conversation ? currentSegment(session)?.nativeId : session.cliConversationId) ?? pristineIds.get(session)
  if (id) adoptClaudeMode(session, mode, id)
}
// SessionStart is the native CLI's prompt-ready signal before a transcript exists.
const pristineIds = new WeakMap<PtySession, string>()
export function observedClaudeMode(session: PtySession): string | undefined {
  const receipt = observed.get(session)
  const id = session.conversation ? currentSegment(session)?.nativeId : session.cliConversationId
  return receipt && (!id || receipt.id === id) ? receipt.mode : undefined
}
/** A switch to `mode` keeps Bypass available only for a chat going from Bypass
 *  to Plan: the approved plan returns there, and a chat that never ran in
 *  Bypass can not reach it through the Plan launch (session-env.ts). */
export function bypassBeforePlan(session: PtySession, mode: string): boolean {
  return mode === 'plan' && (observedClaudeMode(session) ?? launched.get(session)) === 'bypassPermissions'
}
export function publishClaudePermissions(session: PtySession, reason?: string) {
  // The driver declares how its engine changes modes (engine-driver.ts).
  const change = engineDriver(engineOrLegacy(session.engine)).permissionModeChange
  if (change === 'launch')
    return session.permissionModes ? publishEngineModes(session, session.permissionModes, reason) : undefined
  if (change !== 'native') return
  const selected = observedClaudeMode(session) ?? launched.get(session)
  const supported =
    selected !== undefined || pristineIds.has(session) || sessionCliControl(session)?.pinnedModReady() === true
  sendToClient(session.ws, {
    type: 'session:claude-permissions',
    sessionId: session.id,
    available: supported ? selectableClaudeModes : [],
    selected,
    requested: session.launchConfig?.claudePermissionMode,
    reason: reason ?? (supported ? undefined : 'Open the native Console to see the available Claude modes.'),
  })
}

export function observeClaudePermission(session: PtySession, payload: HookInputPayload): void {
  if (
    engineDriver(engineOrLegacy(session.engine)).permissionModeChange !== 'native' ||
    session.teardown ||
    session.isSubAgent ||
    payload.agent_id
  )
    return
  if (
    payload.hook_event_name === 'SessionStart' &&
    payload.source === 'startup' &&
    !session.cliConversationId &&
    !session.launchConfig?.resumeConversationId &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payload.session_id)
  ) {
    const first = pristineIds.get(session) !== payload.session_id
    pristineIds.set(session, payload.session_id)
    // The pinned CLI omits permission_mode on startup. A registered native
    // startup announces its interactive modes; selection comes from launch or hooks.
    if (first && !payload.permission_mode) publishClaudePermissions(session)
  } else if (['Notification', 'UserPromptSubmit', 'SessionEnd'].includes(payload.hook_event_name))
    pristineIds.delete(session)
  const mode = payload.permission_mode
  if (
    typeof mode !== 'string' ||
    !['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].includes(mode) ||
    (observed.get(session)?.id === payload.session_id && observed.get(session)?.mode === mode)
  )
    return
  const nativeId = session.conversation ? currentSegment(session)?.nativeId : session.cliConversationId
  if (!payload.session_id || (nativeId && payload.session_id !== nativeId)) return
  adoptClaudeMode(session, mode, payload.session_id)
}
function adoptClaudeMode(session: PtySession, mode: string, id: string): void {
  const previous = observed.get(session)?.mode ?? launched.get(session)
  observed.set(session, { mode, id })
  notePlanMode(session, previous, mode)
  publishClaudePermissions(session)
}
export function retainClaudeMode(session: PtySession, mode: ClaudeMode, alias?: string): void {
  const id = session.conversation?.id ?? session.cliConversationId ?? pristineIds.get(session)
  if (!id) throw new Error('Claude has not reported the conversation identity.')
  // One atomic write covers the current ID, compaction and multi-engine handoff.
  retainModeSelection(session.tokenId, id, mode, [session.settingsDir, session.cliConversationId ?? undefined, alias])
}

function currentSegment(session: PtySession) {
  const manifest = session.conversation && loadManifest(session.conversation.dir)
  const segment = manifest && activeSegment(manifest)
  return segment?.engine === 'claude' ? segment : undefined
}

/** A CLI may flush the first record while stopping. Preserve it on the new launch. */
export function flushedPristineTranscript(dir: string, id: string): boolean {
  try {
    return fs.statSync(path.join(slugDirOf(dir), id + '.jsonl')).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export function pristineClaudeChatId(session: PtySession): string | undefined {
  const id = pristineIds.get(session)
  if (
    !id ||
    session.conversation ||
    session.cliConversationId ||
    session.inputCount !== 0 ||
    session.mcpCallCount !== 0 ||
    session.jsonlWatcher?.getFilePath() ||
    !sessionCliControl(session)?.pristinePrompt()
  )
    return
  try {
    // The JSONL watcher discovers files asynchronously. A native log already
    // on disk rules out a fresh restart, even before its first WS event.
    if (fs.readdirSync(slugDirOf(session.settingsDir)).some((name) => name.endsWith('.jsonl'))) return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
  }
  return id
}

export function permissionChangeBlocker(
  session: PtySession,
  pristineId = pristineClaudeChatId(session),
): string | undefined {
  if (!pristineId && !observedClaudeMode(session) && !sessionCliControl(session)?.pinnedModReady())
    return 'The active Claude runtime has not reported a permission mode. Use the native Console.'
  const idleSince = sessionCliControl(session)?.safeRestartSince()
  if (!modeChangeIdle(session, !!pristineId))
    return 'Claude must be idle at an empty prompt. Finish or dismiss any pending request in the native Console.'
  if (pristineId) return
  const segment = currentSegment(session)
  const nativeId = session.conversation ? segment?.nativeId : session.cliConversationId
  const transcript = segment ? nativeTranscriptPath(segment) : session.jsonlWatcher?.getFilePath()
  if (
    !nativeId ||
    !transcript ||
    path.basename(transcript) !== nativeId + '.jsonl' ||
    idleSince === undefined ||
    !hasRecordedReply(transcript, idleSince)
  )
    return 'A completed turn must be saved before this chat can resume with another permission mode.'
}

function hasRecordedReply(file: string, submittedAt: number): boolean {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    const start = Math.max(0, size - 128 * 1024)
    const bytes = Buffer.alloc(size - start)
    fs.readSync(fd, bytes, 0, bytes.length, start)
    const rows = bytes.toString('utf8').split('\n')
    if (rows.pop() !== '') return false
    if (start) rows.shift()
    let ended = false
    for (const line of rows.reverse()) {
      if (!line) continue
      const row = JSON.parse(line)
      if (row.isSidechain) continue
      if (row.type === 'system' && row.subtype === 'turn_duration') ended = true
      if (row.type === 'user') return false
      if (row.type === 'assistant' && submittedAt && !(Date.parse(row.timestamp) >= submittedAt)) return false
      if (row.type === 'assistant')
        return (
          ['end_turn', 'stop_sequence'].includes(row.message?.stop_reason) ||
          (ended && row.message?.content?.some((part: { type?: string }) => part.type === 'text'))
        )
    }
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  return false
}
