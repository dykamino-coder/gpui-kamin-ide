//! Настройки синхронизации и общая область дерева и просмотра файла.
import styles from './SyncTree.module.css'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { QuietNote } from '../../common/QuietNote'
import { SyncTree } from './SyncTree'
import { SyncPathRow } from './SyncPathRow'
import { SyncFileViewer } from './SyncFileViewer'
import { useSyncedData } from './useSyncedData'
import { HomeSyncSettings } from './HomeSyncSettings'

export function SyncedDataPanel(): JSX.Element {
  const {
    data, loading, error, selected, fileData, fileLoading, fileError, hasAnything,
    load, forceSyncAndLoad, openFile,
  } = useSyncedData()
  // The switches stand above the rest: it comes with them, not before.
  const [switches, setSwitches] = useState(false)

  return (
    <div class={styles.panel} style="height:100%;box-sizing:border-box;display:flex;flex-direction:column;padding:16px;gap:12px;overflow:auto">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px">
        <h2 style="margin:0;font-size: var(--fs-md);color:var(--text-primary);font-weight:600;flex:1">
          <i class="fas fa-cloud-arrow-up" style="margin-right:8px;color:var(--text-secondary)" />
          Synced data on server
        </h2>
        <Button
          onClick={forceSyncAndLoad}
          disabled={loading}
        >
          <i class="fas fa-upload" style="margin-right:6px" />
          Force sync now
        </Button>
        <Button
          onClick={load}
          disabled={loading}
        >
          <i class={loading ? 'fas fa-spinner fa-spin' : 'fas fa-rotate'} style="margin-right:6px" />
          Reload
        </Button>
      </div>

      <HomeSyncSettings onChanged={load} onKnown={() => setSwitches(true)} />

      {switches && error && (
        <div style="padding:10px 14px;background:var(--tint-red-soft-2);border:1px solid var(--tint-red-border-strong);border-radius:var(--radius-sm);color:var(--accent-red);font-size:var(--fs-sm)">
          <i class="fas fa-triangle-exclamation" style="margin-right:8px" />{error}
        </div>
      )}

      {switches && (data || loading) && (
        <div>
          <SyncPathRow label="Sync base" value={data?.basePath} />
          <SyncPathRow label="Token dir" value={data ? `users/${data.tokenId}` : undefined} />
        </div>
      )}

      <div class={styles.columns} style={{ visibility: switches ? 'visible' : 'hidden' }}>
        <div class={styles.files}>
          {loading && !data && <QuietNote style="color:var(--text-muted);font-size:var(--fs-xs)">Loading…</QuietNote>}
          {data && !hasAnything && (
            <div style="color:var(--text-muted);font-size:var(--fs-xs);padding:8px 2px">Empty — nothing synced yet</div>
          )}
          {data && hasAnything && (
            <SyncTree data={data} onSelect={openFile} selectedAbs={selected?.absPath ?? null} />
          )}
        </div>

        <div style="flex:1;display:flex;flex-direction:column;min-height:0;background:var(--bg-raised);border:1px solid var(--ring-soft);border-radius:var(--radius-md);overflow:hidden">
          <SyncFileViewer
            selected={selected}
            fileData={fileData}
            fileLoading={fileLoading}
            fileError={fileError}
          />
        </div>
      </div>
    </div>
  )
}
