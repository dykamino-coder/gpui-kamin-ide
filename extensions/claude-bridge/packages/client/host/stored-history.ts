// The history of a chat the person disconnected. It has no session, and the copy on this computer lacks what
// the server wrote after the client left, and the interrupted answers with their reason, which are never in
// the transcript. So the server is asked to read the chat (`history:read`), on a socket that opens nothing:
// the chat stays disconnected and no engine starts. The rows go where those of a session go: to the memory of
// this tab, its copy on disk and the pages.
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { ClientMessage } from '../session/client-frames.js'
import { historyStart, historyStatus } from '../session/history.js'
import type { HistoryPartial } from '../session/transcript-model.js'
import { sessionEndpoint } from '../transport/endpoint.js'
import { readFrame, writeFrame } from '../transport/frames.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import { WIRE } from '../transport/wire-versions.js'
import { createHandlerCtx } from './handler-ctx.js'
import type { HandlerCtx, ServerFrame } from './server-frame-types.js'
import type { TabSocket } from './session-tab-ports.js'
import { handleTabFrame, tabFrameHost } from './tab-frame-host.js'
import type { TabSession } from './tab-session.js'

/** How long the first screen of the chat waits for the server: longer, and the local copy is shown first. */
const FIRST_SCREEN_MS = 700
/** A server that says nothing for this long does not answer. */
const SILENCE_MS = 8_000
/** Older pages are asked on the open socket. */
const IDLE_MS = 60_000

/** The first rows go to memory only: the replay that waits for them shows the chat at once and whole. */
const UNSEEN: Pick<HandlerCtx, 'window' | 'batcher'> = {
  window: { webContents: { send: () => {} } },
  batcher: { queueMain() {}, flushMain() {}, queueSubagent() {}, flushSubagent() {}, replaceMain() {} } as unknown as HandlerCtx['batcher'],
}

export class StoredHistory<S extends TabSocket> {
  /** The pages show less than the server may hold. */
  partial: HistoryPartial | undefined
  private socket: S | null = null
  private reading: Promise<boolean> | undefined
  private stop: (() => void) | undefined
  /** All of it was read since the chat has no session. */
  private whole = false
  /** A page shows rows of the chat: what comes now is added to them. */
  private given = false

  constructor(private readonly tab: TabSession<S>) {}

  /** Before a page is given what this computer holds of the chat: what to wait for, if anything. */
  first(): Promise<void> | undefined {
    return this.whole || !this.due() ? undefined : this.beforeFirst()
  }

  private async beforeFirst(): Promise<void> {
    const reading = this.read()
    if (this.given) return
    if (await this.tab.history.getMirrorCursor()) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([reading, new Promise<void>((resolve) => { timer = setTimeout(resolve, FIRST_SCREEN_MS) })])
      clearTimeout(timer)
    } else await reading
    this.given = true
  }

  /** The session ended: its last rows and the reason of the stop are on the server. */
  sessionEnded(): void {
    if (this.due()) void this.read()
  }

  /** A page of the chat this computer does not hold; false: it cannot be asked now. */
  async ask(request: ClientMessage): Promise<boolean> {
    if (!this.due() || !(await this.read()) || this.socket?.readyState !== SOCKET_OPEN) return false
    writeFrame(this.socket, request)
    return true
  }

  /** The chat gets a session of its own, or goes. */
  close(): void {
    this.stop?.()
    this.whole = false
    this.partial = undefined
  }

  private due(): boolean {
    const { tab } = this
    return !tab.disposed && !tab.ws && !!tab.config.token && !!tab.identity.conversationId && !tab.identity.hold &&
      tab.tabHooks.staysDisconnected?.(tab.tabId) === true
  }

  private read(): Promise<boolean> {
    return (this.reading ??= this.open())
  }

  private async open(): Promise<boolean> {
    const { history, identity, config, ports } = this.tab
    const conversationId = identity.conversationId!
    const cold = history.cachedJsonlEntries.length === 0
    this.given ||= !cold
    if (this.partial) this.say('reading')
    let left = false
    this.stop = () => { left = true; this.reading = undefined }
    const cursor = await history.getMirrorCursor()
    if (left) return false
    return new Promise<boolean>((resolve) => {
      const held: ServerFrame[] = []
      let read = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let socket: S | null = null
      const end = () => {
        if (left) return
        left = true
        clearTimeout(timer)
        this.socket = null
        this.reading = this.stop = undefined
        socket?.release?.()
        socket?.close()
        resolve(false)
      }
      const failed = () => {
        if (left) return
        end()
        if (!read && !this.whole && this.due()) this.say('unread')
      }
      const wait = () => {
        clearTimeout(timer)
        timer = setTimeout(read ? end : failed, read ? IDLE_MS : SILENCE_MS)
      }
      this.stop = end
      wait()
      try {
        socket = ports.socket(sessionEndpoint(config.serverUrl), {
          open: () => {
            if (left || !socket) return
            writeFrame(socket, { type: 'history:read', wire: WIRE.session, token: config.token, conversationId, history: historyStart(cursor, cold) })
          },
          message: (raw) => void readFrame<ServerFrame>(raw, (msg) => {
            if (left) return
            wait()
            if (msg.type === 'session:error' || msg.type === 'session:resume-not-found') return failed()
            if (!READ.has(msg.type)) return
            if (read) return this.take(msg)
            if (msg.type !== 'jsonl:status' && msg.type !== 'jsonl:entries') return this.take(msg)
            held.push(msg)
            if (msg.type !== 'jsonl:status' || !historyStatus(msg).replayComplete) return
            read = this.whole = true
            this.partial = undefined
            wait()
            for (const frame of held.splice(0)) this.take(frame, !this.given)
            resolve(true)
          }),
          alive: () => {},
          close: failed,
          error: failed,
        })
        if (left) socket.close()
        else this.socket = socket
      } catch {
        failed()
      }
    })
  }

  private take(msg: ServerFrame, unseen = false): void {
    const ctx = createHandlerCtx(tabFrameHost(this.tab, msg))
    handleTabFrame(msg, unseen ? { ...ctx, ...UNSEEN } : ctx)
  }

  private say(partial: HistoryPartial): void {
    this.partial = partial
    const { window, tabId } = this.tab
    if (this.given && !window.isDestroyed())
      emitPageEvent(window.webContents, 'jsonl-status', tabId, { status: 'offline', historyOffline: true, historyPartial: partial })
  }
}

/** What a reading of the chat brings; everything else belongs to a session. */
const READ = new Set<string>(['jsonl:status', 'jsonl:entries', 'jsonl:segment-response', 'session:cost'])
