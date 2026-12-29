// Moving a chat that sleeps to another engine: straight from what is stored of
// it. Its own engine is not started for that, so a chat whose engine is broken,
// signed out or switched off moves like any other.
import { type ConversationRef, unifiedLogPath } from '../conversation/conversation-ref'
import {
  activeSegment,
  loadManifest,
  UnreadableManifestError,
  type ConversationManifest,
} from '../conversation/manifest'
import { startSegmentPump } from '../conversation/running-segment'
import { UnifiedLog } from '../conversation/unified-log'
import { engineOrLegacy } from '../engine/engines'
import { abandonHookSummary, clearHookNotices, holdHookSummary } from '../hooks/hook-notices'
import type { SleepingSessionEnd } from '../hooks/sleeping-session-end'
import { followCompactLinks } from './compact-links'
import { preparationWorkspaceAttachments } from './conversation-media'
import { engineDriver } from './engine-drivers'
import { moveChat, type SwitchRequest } from './engine-switch'
import type { EngineSwitchResult } from './engine-switch-run'
import { holdConversationIdentity } from './session-conversation-identity'
import { publishSessionTitle } from './session-io'
import { placeConversation } from './session-placement'
import { seedResumedSessionTitle } from './session-title-resume'
import { resumableId, shownHistory, type SleepingChat } from './session-wake'
import { settleSwitchNotices } from './switch-notices'
import type { SwitchedChat, SwitchSource } from './switch-source'
import { unrecordedWords } from './switch-turn'

/** Null: another client has moved the chat to that engine already. */
export async function switchSleepingChat(
  old: SleepingChat,
  ended: SleepingSessionEnd,
  request: SwitchRequest,
): Promise<EngineSwitchResult | null> {
  await old.unstarted?.()
  const chat = await storedChat(old)
  if (chat.engine === request.target.engine) return null
  const { conversation } = chat
  return moveChat(request, holdConversationIdentity(old.id), conversation ?? null, async () => {
    const known = await caughtUp(chat)
    return { known, source: sleepingSource(old, chat, known, ended, request) }
  })
}

/** The chat as its files have it now: another client may have used it since it fell asleep. */
async function storedChat(old: SleepingChat): Promise<SwitchedChat> {
  const engine = engineOrLegacy(old.engine)
  const chat = { ...old, engine, cwd: old.launchConfig?.cwd ?? '' }
  const id = old.unstarted ? old.launchConfig?.resumeConversationId : await resumableId(old)
  if (!id) return { ...chat, cliConversationId: null }
  const placed = await placeConversation(old.tokenId, old.id, {
    engine,
    resumeConversationId: id,
    conversation: old.conversation,
    noSpawnOnNotFound: true,
    // A chat that moved on is not in the directory it had.
    reuseSettingsDir: old.unstarted || followCompactLinks(id) !== id ? undefined : old.settingsDir,
  })
  const { manifest, current } = placed
  const other = placed.engine !== engine
  return {
    ...chat,
    engine: placed.engine,
    settingsDir: current?.settingsDir ?? placed.settingsDir,
    model: (other ? undefined : old.model) ?? current?.model ?? null,
    effort: (other ? undefined : old.effort) ?? current?.effort ?? null,
    conversation: manifest ? { id: manifest.id, dir: manifest.dir } : undefined,
    cliConversationId: manifest?.id ?? placed.resumeId ?? null,
  }
}

/** An engine that died left records nobody has read: they join the chat before
 *  it is handed on. Returns the chat's list of engines, if it has one. */
async function caughtUp({ engine, settingsDir, cliConversationId, conversation }: SwitchedChat) {
  const nativeId = conversation ? activeSegment(listOf(conversation)).nativeId : cliConversationId
  if (nativeId) await engineDriver(engine).completeTranscript?.(settingsDir, nativeId)
  if (!conversation) return null
  await UnifiedLog.ready(unifiedLogPath(conversation))
  const pump = startSegmentPump(conversation)
  try {
    pump?.flush()
  } finally {
    pump?.stop()
  }
  return listOf(conversation)
}

function listOf(conversation: ConversationRef) {
  const manifest = loadManifest(conversation.dir)
  if (!manifest) throw new UnreadableManifestError()
  return manifest
}

function sleepingSource(
  old: SleepingChat,
  chat: SwitchedChat,
  before: ConversationManifest | null,
  ended: SleepingSessionEnd,
  { ws }: SwitchRequest,
): SwitchSource {
  let leaving = false
  const nativeId = before ? activeSegment(before).nativeId : chat.cliConversationId
  const origin = nativeId ? { engine: chat.engine, nativeId } : undefined
  holdHookSummary(old.id)
  return {
    chat,
    attachments: preparationWorkspaceAttachments(ws),
    unchanged: 'The chat stays with its current engine.',
    flush: () => {}, // nothing writes
    async settleTurn(file, shownTurn, interrupt) {
      return { entries: interrupt ? [] : unrecordedWords(chat, file, shownTurn, origin), timedOut: false }
    },
    working: () => false,
    get leaving() {
      return leaving
    },
    cut: () => {},
    joined(ref) {
      chat.conversation = ref
    },
    async stop() {
      leaving = true
    },
    goOn: () => {},
    release(next, keepHistory, known) {
      leaving = true
      const closed = () => {
        settleSwitchNotices(old.id, next)
        clearHookNotices(old.id)
      }
      void ended.run('engine_switch').then(closed, closed)
      if (old.title) publishSessionTitle(next, old.title.title, old.title.source)
      else void seedResumedSessionTitle(next, [chat.cliConversationId])
      // What the client shows is the chat's shared log only if the chat had one when it was shown.
      const history = keepHistory && known?.id === old.conversation?.id ? shownHistory(old) : undefined
      return { carried: { moved: [], returned: [] }, history: known && history?.cursor ? history : undefined }
    },
    close() {
      if (leaving) return
      abandonHookSummary(old.id)
      clearHookNotices(old.id)
    },
  }
}
