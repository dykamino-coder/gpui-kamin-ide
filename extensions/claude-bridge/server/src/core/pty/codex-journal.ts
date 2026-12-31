// The transcript of one ChatGPT thread: its events projected into rows, in the
// order codex sent them. A row can wait for a remote picture or for the disk;
// everything after it waits behind it.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { SwitchMarkerEntry } from '../conversation/switch-record'
import { lastUuidIn } from '../conversation/log-read'
import { hasRemoteImages, InOrder, inlineRemoteImages } from '../codex/codex-media'
import { JournalFile, type JournalWatch } from '../codex/journal-file'
import { CodexTranscriptProjector, type CodexTranscriptEntry } from '../codex/transcript'
import { noteAppended } from '../engine/transcript-digest'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import { transcriptTail } from './codex-transcript-state'
import { errorText } from '@kamin/bridge-contracts/error-text'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.codex-journal')

/** What the person reads when the disk refuses the rows of their chat. */
export function describeUnsaved(error: unknown): string {
  const reason = errorText(error)
  return `The server cannot save this chat now, so new messages do not appear. They will as soon as it can. ${reason}`
}

export interface JournalHooks extends JournalWatch {
  /** What the chat knows and codex's event does not is added to its rows. */
  complete(entries: CodexTranscriptEntry[]): CodexTranscriptEntry[]
  observe(event: AgentEvent, written: boolean): void
}

export class CodexJournal {
  private readonly projector: CodexTranscriptProjector
  private readonly rows: JournalFile
  private lastUsage?: string
  private readonly order = new InOrder((error) =>
    warnLog('codex transcript write failed', { file: this.file, error: String(error) }),
  )
  /** The last row on disk when the thread was opened (none: a new thread). */
  readonly resumedAt: string | null

  constructor(
    readonly file: string,
    cwd: string | undefined,
    private readonly hooks: JournalHooks,
    model?: string | null,
  ) {
    const { parent, usage } = transcriptTail(file)
    this.resumedAt = parent
    this.lastUsage = usage
    this.projector = new CodexTranscriptProjector(cwd, parent)
    if (model) this.projector.setModel(model)
    this.rows = new JournalFile(file, hooks)
  }

  private readonly discarded = new Set<string>()

  /** Picture downloads count as pending even before the first disk write. */
  get pending(): boolean {
    return this.order.pending || this.rows.behind
  }

  /** Hold new events through both the engine decision and local publication. */
  async hold(acquire: () => Promise<() => void>): Promise<() => void> {
    let resume!: () => void
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    this.run(() => gate)
    try {
      const release = await acquire()
      return () => {
        try {
          release()
        } finally {
          resume()
        }
      }
    } catch (error) {
      resume()
      throw error
    }
  }

  /** Rows are waiting for the disk. */
  get behind(): boolean {
    return this.rows.behind
  }

  setModel(model: string): void {
    this.run(() => this.projector.setModel(model))
  }

  /** The file was cut at another row (/rewind). */
  rewound(parent: string | null, turns: readonly string[] = []): void {
    for (const turn of turns) this.discarded.add(turn)
    this.lastUsage = transcriptTail(this.file).usage
    this.projector.resetParent(parent)
  }

  add(event: AgentEvent): void {
    this.run(() => {
      if ('turnId' in event && event.turnId && this.discarded.has(event.turnId)) {
        warnLog('Ignored late event of a discarded turn', { kind: event.kind })
        return
      }
      return hasRemoteImages(event) ? inlineRemoteImages(event).then((ready) => this.write(ready)) : this.write(event)
    })
  }

  addSwitchMarker(marker: SwitchMarkerEntry): void {
    this.run(() => {
      const written = this.rows.append([{ ...marker, parentUuid: lastUuidIn(this.file) }])
      const follow = () => {
        noteAppended(this.file)
        this.projector.resetParent(marker.uuid)
      }
      return written === true ? follow() : Promise.resolve(written).then((done) => void (done && follow()))
    })
  }

  /** Runs once everything added so far is written. */
  run(step: () => void | Promise<void>): void {
    this.order.run(step)
  }

  /** Everything added so far is written, or `limitMs` passed. */
  settled(limitMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, limitMs)
      this.run(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private write(event: AgentEvent): void | Promise<void> {
    const entries = this.hooks.complete(this.projector.project(event))
    const usage = event.kind === 'usage' ? entries[0]?.uuid : undefined
    if (usage && usage === this.lastUsage) return
    const written = entries.length > 0 && this.rows.append(entries)
    if (typeof written !== 'boolean') return written.then((done) => this.wrote(event, usage, done))
    this.wrote(event, usage, written)
  }

  private wrote(event: AgentEvent, usage: string | undefined, written: boolean): void {
    if (written) {
      noteAppended(this.file)
      if (usage) this.lastUsage = usage
    }
    this.hooks.observe(event, written)
  }
}
