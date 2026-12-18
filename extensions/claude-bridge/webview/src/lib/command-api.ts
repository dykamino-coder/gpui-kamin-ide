// `window.bridgeCmd` — drive the Bridge chat by COMMAND instead of by clicking.
//
// Reproducing a report ("send a /compact, check a new segment appears") through
// the UI means finding a button in an iframe inside a webview, and every such
// step is its own way to fail — so a failure never cleanly says whether the
// FEATURE or the driving broke. These commands call the same functions the
// buttons do (`sendMessageToTab`, `openDisplaySegment`), so a scripted run and a
// human click exercise one code path.
//
// Reads that can lie are the other half. `segments()` and `entries()` are empty
// or half-built while the view rebuilds (a compaction clears the store and
// re-replays), so every read carries `settling` and the waiters below refuse to
// resolve inside that window — see `lib/command-wait.ts`.
//
// `raw()` is the general case: every bridge channel by name, so the surface
// covers all of Bridge without this file having to enumerate it.
import { resumeNotFoundError } from '@kamin/bridge-client/session/resume-not-found'
import { switchChatEngine } from './switch-chat-engine'
import { isModelSelection } from '@kamin/bridge-contracts/agent-preferences'
import { LEGACY_ENGINE, type AgentEngine, type KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs, selectChatTab } from '../signals/tabs'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { activeSegmentIdx, displaySegments } from '../signals/compact-segments'
import { formatOpenTimeline, getOpenTimeline, lastEngineSwitch, lastOpenPhase, stalledForMs } from '../signals/open-timeline'
import { sendMessageToTab } from './send-message'
import { openDisplaySegment } from './open-segment'
import { snapshot } from './command-state'
import { previewEntry, type BridgeState, type EntryPreview } from './command-model'
import { waitFor, waitForIdle, waitForChange, type StatePredicate, type IdleOptions } from './command-wait'

/** A read that says whether it can be trusted, instead of returning `[]` during
 *  a rebuild and letting the caller read that as "there are none". */
export interface Reading<T> {
  settling: boolean
  items: T[]
}

export interface SegmentInfo {
  idx: number
  key: string
  ts: string
  count: number
  latest: boolean
  active: boolean
}

export interface BridgeCommandApi {
  help(): string[]
  state(): BridgeState
  timeline(): { line: string; waitingOn: string; stalledMs: number; marks: unknown[]; engineSwitch?: ReturnType<typeof lastEngineSwitch> }
  tabs(): Array<{ id: string; label: string; title: string; status: string; active: boolean; resumeNotFound: boolean }>
  changeModel(tabId: string, model: string, engine: AgentEngine): void
  switchTab(id: string): Promise<BridgeState>
  send(text: string, tabId: string): string
  sendAndWait(text: string, tabId: string, opts?: IdleOptions): Promise<BridgeState>
  stop(): void
  entries(n?: number): Reading<EntryPreview>
  segments(): Reading<SegmentInfo>
  openSegment(idx: number): Promise<BridgeState>
  raw(method: string, ...args: unknown[]): unknown
  channels(): string[]
  waitFor(check: StatePredicate, timeoutMs?: number): Promise<BridgeState>
  waitForIdle(opts?: IdleOptions): Promise<BridgeState>
  waitForChange(field: keyof BridgeState, timeoutMs?: number): Promise<BridgeState>
}

export function installCommandApi(bridge: KaminBridgeApi): void {
  // A send names its tab. "Whatever is active" was the misroute: a createTab
  // that completed after its caller gave up left the OLD chat active, and the
  // next send landed in a different conversation.
  const targetTab = (tabId: unknown, sending = false): string => {
    if (typeof tabId !== 'string' || !tabId) throw new Error('send needs an explicit tab id')
    const tab = tabs.value.find(t => t.id === tabId)
    if (!tab) throw new Error(`no tab ${tabId}`)
    if (sending && tab.resumeNotFound) throw resumeNotFoundError()
    return tabId
  }
  const requireTab = (): string => {
    const id = activeTabId.value
    if (!id) throw new Error('no active tab')
    return id
  }

  const api: BridgeCommandApi = {
    help: () => [
      'state() — …/working/settling/busy. `settling` = the view is mid-rebuild; reads are NOT trustworthy',
      'waitForIdle({stableMs=1500}) — the ONE to await after send(): not busy AND state held still',
      'RESUME_NOT_FOUND — inspect state().resumeNotFound before retrying a saved conversation',
      'waitFor(pred, ms) — pred is a function over the state snapshot',
      'waitForChange(field, ms) — resolve when a field actually moves',
      'sendAndWait(text, tabId) — send() then waitForIdle(); use for /compact',
      'send(text, tabId) — same path as the Send button, to that tab only; returns it',
      'stop() — interrupt the current turn',
      'changeModel(tabId, model, engine) — switch the active idle chat with its visible answer',
      'tabs() / switchTab(id) — switchTab awaits the new tab binding',
      'entries(n=10) / segments() — return {settling, items}; ignore items when settling',
      'openSegment(idx) — awaits the segment load',
      'raw(method, ...args) — call ANY bridge channel by name; channels() lists them',
    ],

    state: snapshot,

    timeline: () => {
      const id = activeTabId.value
      return {
        line: formatOpenTimeline(id),
        waitingOn: lastOpenPhase(id),
        stalledMs: stalledForMs(id),
        marks: getOpenTimeline(id),
        engineSwitch: lastEngineSwitch(id),
      }
    },

    tabs: () =>
      tabs.value.map((t) => ({
        id: t.id,
        label: t.label ?? '',
        title: t.sessionTitle ?? '',
        status: t.status ?? '',
        resumeNotFound: t.resumeNotFound === true && t.status === 'error',
        active: t.id === activeTabId.value,
      })),

    changeModel: (tabId, model, engine) => {
      const tab = tabs.peek().find(t => t.id === tabId)
      const state = snapshot()
      if (!tab || tabId !== state.activeTabId || tabId !== state.boundTabId || state.busy || state.queued)
        throw new Error('Chat is not ready to switch')
      if (engine === undefined || !isModelSelection(model, engine)) throw new Error('Invalid engine or model')
      if ((tab.engine ?? LEGACY_ENGINE) === engine) bridge.changeModel(tabId, model, engine)
      else if (!switchChatEngine(bridge, tabId, model, engine)) throw new Error('A switch of this chat is running')
    },

    /** Awaits the switch: the new tab's transcript has to replay and bind, and
     *  until it does every read still describes the OLD session. */
    switchTab: async (id: string) => {
      selectChatTab(bridge, targetTab(id))
      // Binding and replay already gate the view. Only a sent turn needs a quiet interval.
      return waitForIdle({ stableMs: 0, failOnRefusal: true }, id)
    },

    /** Returns the tab it went to, so a script can assert the target rather than
     *  assume the active tab didn't move under it. */
    send: (text: string, tabId: string) => {
      const id = targetTab(tabId, true)
      sendMessageToTab(bridge, id, text)
      return id
    },

    /** Send, then wait for the view to settle — not merely for the turn to end.
     *  A compaction ends its turn and THEN rebuilds the store and the segment
     *  strip; stopping at the turn boundary reads the gap. */
    sendAndWait: async (text: string, tabId: string, opts?: IdleOptions) => {
      const id = targetTab(tabId, true)
      // Idleness is observed on the shown chat; waiting on another tab than
      // the one sent to would report the wrong conversation.
      if (id !== activeTabId.value) throw new Error(`sendAndWait observes the shown chat; switchTab(${id}) first`)
      sendMessageToTab(bridge, id, text)
      // sendMessageToTab has already registered the optimistic submission synchronously.
      return waitForIdle(opts, id)
    },

    stop: () => {
      bridge.interruptSession(requireTab())
    },

    entries: (n = 10) => {
      const s = snapshot()
      const id = activeTabId.value
      const all = id ? (jsonlEntriesByTab.value.get(id) ?? []) : []
      return { settling: s.settling, items: all.slice(-n).map(previewEntry) }
    },

    segments: () => {
      const s = snapshot()
      return {
        settling: s.settling,
        items: displaySegments.value.map((seg, i) => ({
          idx: i,
          key: seg.key,
          ts: seg.ts ?? '',
          count: seg.count ?? 0,
          latest: !!seg.isLatest,
          active: seg.residentIdx === activeSegmentIdx.value,
        })),
      }
    },

    openSegment: (idx: number) => {
      const segs = displaySegments.value
      const seg = segs[idx]
      if (!seg) throw new Error(`no segment ${idx} (have ${segs.length})`)
      const id = requireTab()
      openDisplaySegment(bridge, seg, segs.length)
      return waitForIdle({}, id)
    },

    raw: (method: string, ...args: unknown[]) => {
      const fn = (bridge as unknown as Record<string, unknown>)[method]
      if (typeof fn !== 'function') throw new Error(`no bridge method "${method}"`)
      return (fn as (...a: unknown[]) => unknown)(...args)
    },

    channels: () =>
      Object.keys(bridge as unknown as Record<string, unknown>)
        .filter((k) => typeof (bridge as unknown as Record<string, unknown>)[k] === 'function')
        .sort(),

    waitFor,
    waitForIdle,
    waitForChange: (field, timeoutMs) => waitForChange(field, timeoutMs),
  }

  ;(window as unknown as Record<string, unknown>).bridgeCmd = api
}
