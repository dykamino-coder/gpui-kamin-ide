import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { projectsDir, transcriptIdOf } from '../conversation/native-paths'
import { watchActivity, type ActivityWatch } from '../utils/file-activity'
import { registeredTimers } from '../utils/registered-timers'
import { OwedRun } from './owed-run'
import type { WatchedTranscript } from './watched-transcript'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.transcript-discovery')
export const PROJECTS_DIR = projectsDir()
const DISCOVERY_TIMEOUT_MS = 300_000 // 5 min — repeat the empty-history status

interface DiscoveryHost {
  /** Bridge names the transcript itself: no other file is looked for. */
  fixed: () => string | undefined
  /** A transcript older than the session belongs to another one. */
  sessionCreatedAt: number
  found: (file: string) => void
  /** There is nothing to replay (yet). */
  empty: () => void
}

/** Finds the transcript a new session writes: the known file, or the newest
 *  .jsonl of the session's slug directory (of all projects without one). */
export class TranscriptDiscovery {
  private watch: ActivityWatch | null = null
  private timeout: ReturnType<typeof setTimeout> | null = null
  private scans: OwedRun | null = null
  private resumed?: string

  constructor(
    private readonly at: WatchedTranscript,
    private readonly host: DiscoveryHost,
  ) {}

  private over(): boolean {
    return this.at.stopped || !!this.at.filePath
  }

  /** `resumed`: the chat the CLI resumed; `/clear` may have left newer ones beside it. */
  start(resumed?: string): void {
    this.resumed = resumed
    let announcedNothingToReplay = false
    const scans = new OwedRun(async () => {
      if (this.over()) return false
      const found = await this.find()
      this.at.timing('discovery.tick', found ? 'FOUND' : 'no-file')
      if (found && !this.at.stopped) {
        this.stop()
        this.at.filePath = found
        this.host.found(found)
      } else if (!this.at.stopped && !announcedNothingToReplay) {
        // No transcript yet — the case for EVERY brand-new chat, since the CLI
        // writes its JSONL only once the first turn happens. `replayComplete`
        // is the client's sole "the chat is loaded" signal (it binds the tab,
        // drops the load-cover and enables the composer), so staying quiet
        // parked every new chat under the cover for the client's full 20s
        // give-up watchdog. There is nothing to replay, which is an ANSWER.
        // Discovery keeps listening; when the file appears the normal replay
        // sends the entries and its own replayComplete.
        announcedNothingToReplay = true
        this.host.empty()
      }
      return false
    })
    this.scans = scans
    // A write during an awaited scan still owes a scan begun after that write.
    const tick = () => scans.request()

    // Scan immediately: waiting a poll interval delayed every session's open by
    // that much, and delayed the "nothing to replay" answer above with it.
    const fixed = this.host.fixed()
    this.watch = watchActivity(fixed ? path.dirname(fixed) : (this.at.slugDir ?? PROJECTS_DIR), tick, tick)
    void tick()

    // Still nothing to replay. The client caches the last lifecycle status and
    // re-sends it on every reveal; a bare `searching` here replaced the earlier
    // completion and turned the next reveal of this empty chat into a replay
    // that never completes.
    this.timeout = setTimeout(() => !this.over() && this.host.empty(), DISCOVERY_TIMEOUT_MS)
  }

  /** The file may be there now. Settles once a scan begun after this call is done. */
  poke(): Promise<void> | undefined {
    return this.scans?.request()
  }

  stop(): void {
    this.watch?.clear()
    this.watch = null
    if (this.timeout) clearTimeout(this.timeout)
    this.timeout = null
  }

  private async find(): Promise<string | null> {
    const fixed = this.host.fixed()
    const known = fixed ?? this.resumed
    if (known && (await fsp.lstat(known).catch(() => null))?.isFile()) return known
    if (fixed) return null
    if (this.at.slugDir) return this.newestIn(this.at.slugDir)

    // Fallback: scan all slug directories under ~/.claude/projects/
    let slugDirs: fs.Dirent[]
    try {
      slugDirs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true })
    } catch {
      return null
    }

    let bestPath: string | null = null
    let bestMtime = 0

    for (const dir of slugDirs) {
      if (this.at.stopped) return null
      if (!dir.isDirectory()) continue
      const found = await this.newestIn(path.join(PROJECTS_DIR, dir.name))
      if (!found) continue
      try {
        const stat = await fsp.stat(found)
        if (stat.mtimeMs > bestMtime) {
          bestMtime = stat.mtimeMs
          bestPath = found
        }
      } catch {
        /* skip */
      }
    }
    return bestPath
  }

  /** The newest .jsonl file of one directory, written after the session's start. */
  private async newestIn(dir: string): Promise<string | null> {
    let files: fs.Dirent[]
    try {
      files = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }

    let bestPath: string | null = null
    let bestMtime = 0

    for (const file of files) {
      if (this.at.stopped) return null
      if (!file.isFile() || !transcriptIdOf(file.name)) continue
      const filePath = path.join(dir, file.name)
      try {
        const stat = await fsp.stat(filePath)
        if (stat.mtimeMs > this.host.sessionCreatedAt && stat.mtimeMs > bestMtime) {
          bestMtime = stat.mtimeMs
          bestPath = filePath
        }
      } catch {
        /* skip */
      }
    }

    return bestPath
  }
}
