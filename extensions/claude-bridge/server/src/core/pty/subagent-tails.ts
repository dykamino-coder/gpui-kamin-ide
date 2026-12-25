import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { readSubagentMeta } from '../project-sessions/agent-metadata'
import { ActivityGroup } from '../utils/activity-group'
import { OwedRun } from './owed-run'
import { SubagentFiles } from './subagent-files'
import { SubagentJsonlWatcher } from './subagent-jsonl-watcher'
import { replacedTranscript, transcriptStat, type TranscriptStat } from './subagent-revision'
import { logSubagentScan } from './subagent-scan-log'
import type { SubagentSender } from './transcript-output'
import type { WatchedTranscript } from './watched-transcript'

// Retire a subagent watcher after this long with no file growth — a completed
// subagent shouldn't hold a live timer + inotify handle for the whole session.
const SUBAGENT_RETIRE_MS = 5 * 60_000
// Bound retired-file stats to once per minute per path, rather than every 4s
// scan across hundreds of open sessions. A resumed subagent may wait up to 60s.
const RETIRED_SUBAGENT_CHECK_MS = 60_000
interface RetiredSubagent {
  offset: number
  stat: TranscriptStat
  revision?: string
  nextCheckAt: number
}

interface SubagentHost {
  /** Absent: this client follows no subagents. */
  send?: SubagentSender
  /** The owner's sender, taken before a scan's first await. */
  capture?: () => SubagentSender
  /** The folder of the running segment's child journals; null: beside the transcript. */
  dir: () => string | null | undefined
  /** The child journal folders of every segment, when there are several. */
  dirs: () => readonly string[] | undefined
  /** A paged reader learns of every child here. */
  scanned: (dirs: readonly (string | null)[], live: () => boolean) => Promise<void>
}

/** Streams the journals of the chat's subagents to its client: all of them, or
 *  only the one a paged reader has open. */
export class SubagentTails {
  /** Active subagent JSONL watchers (keyed by file path) */
  private readonly watchers = new Map<string, SubagentJsonlWatcher>()
  private readonly retired = new Map<string, RetiredSubagent>()
  private readonly scans = new OwedRun(() => this.scanOnce())
  // A file switch invalidates discoveries as well as already running readers.
  private generation = 0
  private readonly changes = new ActivityGroup(() => this.scan())
  private selected: string | null = null
  private readonly files = new SubagentFiles()

  constructor(
    private readonly at: WatchedTranscript,
    private readonly host: SubagentHost,
  ) {}

  /** Watch by transcript path. Parallel agents can share the same display name.
   *  Settles after a scan that started after this request (one scan at a time). */
  scan(): Promise<void> {
    return this.at.stopped || !this.host.send ? Promise.resolve() : this.scans.request()
  }

  select(agentId: string | null): void {
    if (agentId !== null && !/^[a-zA-Z0-9_-]{1,160}$/.test(agentId)) return
    // Download/selection commands use the bare hash; deliveries and filenames
    // use the CLI's agent- prefix. Accept either representation at this boundary.
    // A running agent is selected by its Agent call (toolu_…), resolved per scan.
    if (agentId !== null && !agentId.startsWith('agent-') && !agentId.startsWith('toolu_')) agentId = `agent-${agentId}`
    if (this.selected === agentId) return
    // The reader learnt the file id of the agent it opened by its call: same file, keep streaming.
    const sameFile =
      agentId !== null &&
      this.selected !== null &&
      this.watchers.size > 0 &&
      this.files.known(this.selected) === agentId
    this.selected = agentId
    if (sameFile) return
    this.release()
    void this.scan()
  }

  /** Stops every reader; the next scan begins anew. */
  release(): void {
    this.generation++
    this.files.clear()
    for (const watcher of this.watchers.values()) watcher.stop()
    this.watchers.clear()
    this.retired.clear()
  }

  stop(): void {
    this.changes.clear()
    this.release()
  }

  /** `subagents/` beside the transcript, where every engine's child journals live. */
  private dir(): string | null {
    const { filePath, slugDir } = this.at
    if (!filePath || !slugDir) return null
    return this.host.dir() ?? path.join(slugDir, path.basename(filePath, '.jsonl'), 'subagents')
  }

  /** One line per change of the scanned directory's state (subagent-scan-log.ts). */
  private log(text: string): void {
    logSubagentScan(this.dir() ?? `skip:${this.at.filePath ?? ''}`, text)
  }

  private async scanOnce(): Promise<boolean> {
    if (this.at.stopped || !this.host.send) return false
    const { generation } = this
    const live = () => !this.at.stopped && generation === this.generation
    // Capture the owner's sender BEFORE discovery performs its first await.
    const send = this.host.capture?.() ?? this.host.send
    await this.scanFiles(live, send)
    // A switch/selection during an awaited discovery owes the new owner a scan.
    return !this.at.stopped && !live()
  }

  private async scanFiles(live: () => boolean, send: SubagentSender): Promise<void> {
    const { paged } = this.at
    const dirs = this.host.dirs() ?? [this.dir()]
    this.changes.sync(dirs)
    if (paged) await this.host.scanned(dirs, live)
    if (paged && !this.selected) return
    const now = Date.now()
    await this.retireIdle(live, now)
    if (!live()) return
    const dir = this.dir()
    if (!dir) return this.log(`scan skip: filePath=${!!this.at.filePath} slugDir=${!!this.at.slugDir}`)

    const target = paged && this.selected ? await this.files.resolve(dir, this.selected, live) : null
    if (!live()) return
    if (paged) {
      // A call can move or lose its binding while its panel stays open.
      // Invalidate outstanding deliveries before tailing the replacement.
      if (this.watchers.size && (!target || !this.watchers.has(path.join(dir, target + '.jsonl')))) {
        this.release()
        return
      }
      if (!target) return
    }

    let files: string[]
    try {
      files = paged ? [`${target}.jsonl`] : await fsp.readdir(dir)
    } catch {
      return this.log(`scan: no dir ${dir}`)
    }
    if (!live()) return
    this.log(`scan: ${files.length} files in ${dir}`)
    try {
      for (const file of files) {
        if (!live()) return
        if (file.endsWith('.jsonl')) await this.follow(path.join(dir, file), live, send, now)
      }
    } catch {
      /* directory read error */
    }
  }

  /** Retire watchers for subagents that finished (JSONL is append-only +
   *  terminal, so no growth for SUBAGENT_RETIRE_MS means done). Without this
   *  every subagent a session ever spawned kept a live 2s stat timer + inotify
   *  handle until the whole session ended — thousands accumulate over hours of
   *  team-spawning and burn a core / hit the inotify limit. Keep the consumed
   *  offset so rediscovery cannot replay a completed transcript forever. */
  private async retireIdle(live: () => boolean, now: number): Promise<void> {
    for (const [p, w] of this.watchers) {
      if (now - w.getLastActivityAt() <= SUBAGENT_RETIRE_MS) continue
      let stat: fs.Stats
      try {
        stat = await fsp.stat(p)
      } catch (error) {
        if (!live()) return
        // The transcript is gone: nothing to tail and no offset worth
        // keeping. Dropping the watcher frees its timers and lets a file
        // that appears at this path again be discovered as a new one.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          w.stop()
          this.watchers.delete(p)
        }
        continue
      }
      if (!live()) return
      w.stop()
      this.retired.set(p, {
        offset: w.getLastOffset(),
        stat: w.lastStat ?? transcriptStat(stat),
        revision: w.revision,
        nextCheckAt: now + RETIRED_SUBAGENT_CHECK_MS,
      })
      this.watchers.delete(p)
    }
  }

  /** Starts a reader of this journal, unless it has one or has nothing new. */
  private async follow(jsonlPath: string, live: () => boolean, send: SubagentSender, now: number): Promise<void> {
    if (this.watchers.has(jsonlPath)) return
    const { paged } = this.at
    const retired = this.retired.get(jsonlPath)
    if (retired && now < retired.nextCheckAt) return
    let stat: fs.Stats
    try {
      stat = await fsp.stat(jsonlPath)
      if (!stat.isFile()) return
    } catch {
      return
    }
    if (!live()) return

    let startOffset: number | undefined
    if (retired) {
      retired.nextCheckAt = now + RETIRED_SUBAGENT_CHECK_MS
      if (!replacedTranscript(retired.stat, stat)) {
        if (stat.size <= retired.offset) return
        startOffset = retired.offset
      }
    }

    // agentId = unique file hash (e.g. "agent-abb9aa0ce2ca83d38"), agentName = display name from meta
    const agentId = path.basename(jsonlPath).replace('.jsonl', '')
    const meta = await readSubagentMeta(jsonlPath.slice(0, -'.jsonl'.length) + '.meta.json')
    const agentName = meta?.agentType || agentId
    const toolUseId = meta?.toolUseId
    if (!live()) return
    if (paged && this.selected?.startsWith('toolu_') && toolUseId !== this.selected) return
    // The Agents panel links the file to the Agent call that spawned it.
    const stamp = (entries: JsonlEntry[]): JsonlEntry[] =>
      toolUseId ? entries.map((entry) => ({ ...entry, _toolUseId: toolUseId })) : entries

    console.log(`[subagent] watcher start: ${agentName} (${path.basename(jsonlPath)})`)
    const watcher = new SubagentJsonlWatcher(
      agentName,
      jsonlPath,
      (entries) => {
        if (!live()) return false
        console.log(`[subagent] send ${agentName}: ${entries.length} entries`)
        return send(agentName, stamp(entries), agentId)
      },
      { startOffset, tailOnly: paged, prior: retired ?? { stat: transcriptStat(stat) } },
    )
    this.retired.delete(jsonlPath)
    this.watchers.set(jsonlPath, watcher)
    void watcher.start()
  }
}
