import fs from 'fs'
import { enqueueState, jsonChunks, replaceFile } from '@kamin/bridge-host/state-writer'
import path from 'path'
import { createHash, randomUUID } from 'crypto'
import type { KaminSession } from 'kaminide'
import type { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { hostGeneration } from '@kamin/bridge-host/main/host-generation'
import { openSessionRecord, sessionRecordOf } from '@kamin/bridge-client/host'
import type { ConnectionConfig, TabInfo } from '@kamin/bridge-host/shared/types'

type RestoredTab = Pick<
  TabInfo,
  | 'id'
  | 'label'
  | 'createdAt'
  | 'cwd'
  | 'conversationId'
  | 'chatKey'
  | 'sessionTitle'
  | 'engine'
  | 'model'
  | 'effort'
  | 'workspacePermission'
  | 'permissionSelection'
  | 'dormant'
> & { nativeId?: string; off?: boolean }
interface Snapshot {
  parent: number
  run?: string | undefined
  lineage?: string
  generation: number
  scope: string
  tabs: RestoredTab[]
  activeTabId: string | null
  activeNativeId?: string
}

/** A child-replacement journal, not cold-start session restoration. The shell
 * and credential scope must still match, and only a newer child can consume it.
 * Retained CEF pages therefore keep the same Bridge tab identities. */
export class NativeRespawnState {
  // Only a successful restore continues this family of page documents.
  lineage: string = randomUUID()
  private readonly run = process.env.KAMIN_SHELL_RUN
  private readonly file: string
  private readonly generation = hostGeneration()
  private lastSaved = ''

  constructor(
    storageDir: string,
    private readonly tm: TabManager,
    private readonly config: () => ConnectionConfig,
    private readonly tabToNative: Map<string, string>,
    private readonly nativeToTab: Map<string, string>,
    private readonly nativeActive: () => KaminSession | undefined,
  ) {
    this.file = path.join(storageDir, 'native-child-tabs.json')
  }

  private scope(): string {
    const cfg = this.config()
    return createHash('sha256')
      .update(JSON.stringify([cfg.serverUrl, cfg.token]))
      .digest('hex')
  }

  /** The tab ids of the previous run and the native sessions they showed, read
   *  before this run writes its own: a frame a page sent before KaminIDE closed
   *  names a tab of that run (tab ids are new at every cold start). */
  previousTabs(): Map<string, string> {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Snapshot>
      return new Map(
        (Array.isArray(saved.tabs) ? saved.tabs : [])
          .filter((tab): tab is RestoredTab & { nativeId: string } => typeof tab?.id === 'string' && typeof tab.nativeId === 'string')
          .map((tab) => [tab.id, tab.nativeId]),
      )
    } catch {
      return new Map()
    }
  }

  /** True when a previous child's journal was consumed (this is a respawn). */
  restore(sessions: readonly KaminSession[], active: KaminSession | undefined): boolean {
    if (this.generation <= 1 || !this.config().token) return false
    let saved: Snapshot
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Snapshot
    } catch {
      return false
    }
    if (
      !saved ||
      !Array.isArray(saved.tabs) ||
      (this.run ? saved.run !== this.run : saved.parent !== process.ppid) ||
      saved.generation >= this.generation ||
      saved.scope !== this.scope()
    )
      return false
    if (saved.lineage) this.lineage = saved.lineage
    const nativeSessions = new Map(sessions.map((s) => [s.id, s]))
    const cfg = this.config()
    for (const tab of saved.tabs) {
      // A native disconnect/delete during the outage takes precedence.
      if (tab.nativeId && !nativeSessions.get(tab.nativeId)?.open) continue
      // The journal's engine and model replace the profile's even when unset.
      // Nothing attaches because the child was replaced: a chat comes back when
      // it is on the screen, one the person disconnected when they ask for it.
      openSessionRecord(
        this.tm,
        cfg,
        sessionRecordOf(tab, 'replace'),
        {
          background: true,
          dormant: tab.dormant === true || (!tab.off && tab.id !== saved.activeTabId),
          toRead: tab.id !== saved.activeTabId,
          restored: { id: tab.id, label: tab.label, createdAt: tab.createdAt, manuallyDisconnected: tab.off === true },
        },
      )
      if (tab.nativeId) {
        this.tabToNative.set(tab.id, tab.nativeId)
        this.nativeToTab.set(tab.nativeId, tab.id)
      }
    }
    // Prefer a native selection changed during the outage, otherwise preserve
    // the Bridge selection even when the native session service has no active.
    const changed = active && active.id !== saved.activeNativeId
    const selected = changed ? this.nativeToTab.get(active.id) : saved.activeTabId
    if (selected && this.tm.getTab(selected)) {
      if (changed) this.tm.attachDormant(selected, true)
      this.tm.switchTab(selected)
    }
    return true
  }

  async save(): Promise<void> {
    if (this.generation === 0) return // not the supervised native runtime
    const snapshot: Snapshot = {
      parent: process.ppid,
      run: this.run,
      lineage: this.lineage,
      generation: this.generation,
      scope: this.scope(),
      tabs: this.tm
        .listTabs()
        .map(
          ({
            id,
            label,
            createdAt,
            cwd,
            conversationId,
            chatKey,
            sessionTitle,
            engine,
            model,
            effort,
            workspacePermission,
            permissionSelection,
            dormant,
            manuallyDisconnected,
          }) => ({
            effort,
            id,
            label,
            createdAt,
            cwd,
            conversationId,
            chatKey,
            sessionTitle,
            engine,
            workspacePermission,
            permissionSelection: permissionSelection && { ...permissionSelection },
            dormant,
            off: manuallyDisconnected,
            model: model ?? this.tm.getTab(id)?.config.model,
            nativeId: this.tabToNative.get(id),
          }),
        ),
      activeTabId: this.tm.getActiveTabId(),
      activeNativeId: this.nativeActive()?.id,
    }
    try {
      await enqueueState(this.file, async () => {
        const hash = createHash('sha256')
        const parts: string[] = []
        for await (const part of jsonChunks(snapshot)) {
          parts.push(part)
          hash.update(part)
        }
        const digest = hash.digest('hex')
        if (digest === this.lastSaved) return
        await replaceFile(this.file, (async function* () { yield* parts })(), { durable: false })
        this.lastSaved = digest
      }, this)
    } catch {
      /* an unavailable journal must not interrupt session interaction */
    }
  }
}
