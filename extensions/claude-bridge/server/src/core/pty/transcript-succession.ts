import fs from 'node:fs'
import path from 'node:path'
import { slugDirOf } from '../conversation/native-paths'
import { compactionScanner, type CompactionSub } from './compaction-scanner'
import { NewerTranscript } from './newer-transcript'
import { PROJECTS_DIR } from './transcript-discovery'
import type { WatchedTranscript } from './watched-transcript'

/** Why the watcher moved to another transcript: a successor journal of the same
 *  chat, another chat (`/clear`, `/branch`), or the CLI's report that it resumed one. */
export type TranscriptSwitchReason = 'continued' | 'separate' | 'resume'

// A CLI conversation id is the transcript's basename; nothing else may name a path.
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface SuccessionHost {
  sessionCreatedAt: number
  processStartedAt: () => number | undefined
  /** The session's records go on in this file. */
  switchTo: (file: string, reason: TranscriptSwitchReason) => void
}

/** When the chat goes on in another file: the CLI compacted into a new journal,
 *  started or resumed another chat, or the engine named the next file itself. */
export class TranscriptSuccession {
  /** A server-owned transcript has a known path even before its first write. */
  fixed?: string
  private readonly newer: NewerTranscript
  // The process-wide scanner's subscription: one sweep per directory, not per session.
  private sub: CompactionSub | null = null
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly at: WatchedTranscript,
    private readonly host: SuccessionHost,
  ) {
    this.newer = new NewerTranscript(host.processStartedAt)
  }

  /** Compaction detection: subscribe to the shared scanner instead of running
   *  our own 6s readdir timer — N sessions in one project would otherwise each
   *  re-scan the same slug dir every tick. */
  watch(): void {
    const current = this.at.filePath
    // The Codex projector keeps writing this thread's file across compaction.
    if (this.fixed || !current) return
    this.sub = {
      dir: this.at.slugDir || path.dirname(current),
      currentFilePath: current,
      sessionCreatedAt: this.host.sessionCreatedAt,
      left: this.newer.left,
      awaits: this.newer.awaits,
      onNewer: (candidate) => this.discovered(candidate),
    }
    this.unsubscribe = compactionScanner.subscribe(this.sub)
  }

  /** Keep the shared compaction scanner pointed at the file we now tail, so it
   *  compares candidates against the NEW current file, not the compacted one. */
  moved(file: string): void {
    if (this.sub) this.sub.currentFilePath = file
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.sub = null
  }

  /** The CLI's SessionStart hook named its chat; that chat's file when it is another one. */
  report(started: { session_id?: string; source?: string } | undefined): string | null {
    return this.newer.report(started, this.fixed ? null : this.at.filePath)
  }

  discovered(candidate: string): void {
    const from = this.at.filePath
    if (this.at.stopped || !from) return
    void this.newer.judge(from, candidate, (relation) => {
      if (this.at.stopped || this.at.filePath !== from) return
      if (relation === 'separate') this.newer.left.add(from)
      this.host.switchTo(candidate, relation)
    })
  }

  /** Follow the CLI's report that it resumed `conversationId` inline
   *  (SessionStart, source `resume`). The resumed transcript is usually older
   *  and unchanged, so discovery, which only picks newer files born after the
   *  PTY, never selects it (INC-2026-0102). The file left behind stays excluded
   *  from discovery, so a newer abandoned transcript cannot take the view back. */
  adoptResumed(conversationId: string): boolean {
    const current = this.at.filePath
    if (this.at.stopped || this.fixed || !current || !CONVERSATION_ID.test(conversationId)) return false
    // Recorded even when the resumed file is already the current one: the
    // /clear file the CLI left may not have been discovered yet.
    this.newer.resumedAt = Date.now()
    const target = path.join(this.at.slugDir || path.dirname(current), `${conversationId}.jsonl`)
    if (target === current || !fs.existsSync(target)) return false
    this.newer.left.add(current)
    this.newer.left.delete(target)
    this.host.switchTo(target, 'resume')
    return true
  }

  /** The engine projects another conversation into another file (agy's /clear
   *  runs a new conversation in the same process): tail that file instead, the
   *  way discovery follows the Claude CLI's new transcript after its /clear. */
  followFixed(file: string): boolean {
    if (this.at.stopped || !this.fixed || file === this.fixed) return false
    this.fixed = file
    // Not tailing yet: discovery picks the new file up.
    if (this.at.filePath) this.host.switchTo(file, 'separate')
    return true
  }

  /** The chat runs in `settingsDir` now. `projected`: Bridge names its next transcript. */
  leaveSharedLog(settingsDir: string, left: string | null, projected: boolean): void {
    this.at.slugDir = slugDirOf(settingsDir, PROJECTS_DIR)
    if (left) this.newer.left.add(left)
    this.unsubscribe?.()
    this.unsubscribe = null
    this.fixed = projected ? (this.at.filePath ?? undefined) : undefined
    if (!projected && this.sub) {
      this.sub = { ...this.sub, dir: this.at.slugDir }
      this.unsubscribe = compactionScanner.subscribe(this.sub)
      const file = this.newer.enter(this.at.slugDir)
      if (file) this.discovered(file)
    }
  }
}
