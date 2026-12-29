// Data-fetch state + actions of the synced data panel. Owns: tree fetch, file fetch, selection, force-sync.
// Token hash is sha256-hex truncated to 16 chars — must match the
// server's `ensureUserDir` hashing (see src/core/sync/store.ts).

import { useEffect, useState, useMemo, useRef } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { serverFetch } from '../../../lib/server-fetch'
import type { SyncTreePayload, SelectedFile, FilePayload } from './sync-format'
import { ownErrors } from '../../../lib/own-errors'

async function computeHash(token: string): Promise<string> {
  const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}

export interface SyncedDataHandle {
  data: SyncTreePayload | null
  loading: boolean
  error: string | null
  selected: SelectedFile | null
  fileData: FilePayload | null
  fileLoading: boolean
  fileError: string | null
  hasAnything: boolean
  load: () => Promise<void>
  forceSyncAndLoad: () => Promise<void>
  openFile: (sel: SelectedFile) => Promise<void>
}

export function useSyncedData(): SyncedDataHandle {
  const bridge = useBridge()
  const [data, setData] = useState<SyncTreePayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<SelectedFile | null>(null)
  const [fileData, setFileData] = useState<FilePayload | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)

  const treeRequest = useRef(0)
  const fileRequest = useRef(0)

  async function read(path: string, current: () => boolean) {
    const host = ownErrors(bridge)
    const cfg = await host.getConfig()
    if (!current()) return
    if (!cfg?.serverUrl || !cfg.token) throw new Error('No server URL or token configured')
    const httpUrl = cfg.serverUrl.replace(/^ws(s?):\/\//, 'http$1://')
    const hash = await computeHash(cfg.token)
    if (!current()) return
    const resp = await serverFetch(host, httpUrl, `/api/sync/${hash}/${path}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    })
    if (!resp.ok) throw new Error(resp.error || `Server returned ${resp.status}`)
    return resp.data
  }

  async function refresh(force: boolean): Promise<void> {
    const request = ++treeRequest.current
    const current = () => treeRequest.current === request
    setLoading(true)
    setError(null)
    try {
      if (force) {
        const result = await ownErrors(bridge).forceSync()
        if (!current()) return
        if (!result?.ok) throw new Error(result?.error || 'Force sync failed')
      }
      const tree = await read('tree', current)
      if (current()) setData(tree as SyncTreePayload)
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (current()) setLoading(false)
    }
  }

  function load() { return refresh(false) }
  function forceSyncAndLoad() { return refresh(true) }

  async function openFile(sel: SelectedFile): Promise<void> {
    const request = ++fileRequest.current
    const current = () => fileRequest.current === request
    setSelected(sel)
    setFileLoading(true)
    setFileError(null)
    setFileData(null)
    try {
      const file = await read(`file?path=${encodeURIComponent(sel.absPath)}`, current)
      if (current()) setFileData(file as FilePayload)
    } catch (e) {
      if (current()) setFileError(e instanceof Error ? e.message : String(e))
    } finally {
      if (current()) setFileLoading(false)
    }
  }

  // On mount, just LOAD the tree the server already has — don't force a full
  // re-sync before the first paint (that pushes every local file up and blocks
  // the panel behind a slow network round-trip on every open). The user can
  // trigger a fresh push explicitly via the "Force sync now" button.
  useEffect(() => {
    void load()
    return () => {
      treeRequest.current++
      fileRequest.current++
    }
  }, [])

  const hasAnything = useMemo(() => {
    if (!data) return false
    return data.user.tree.length > 0 || data.projects.some(p => p.tree.length > 0)
  }, [data])

  return {
    data, loading, error, selected, fileData, fileLoading, fileError, hasAnything,
    load, forceSyncAndLoad, openFile,
  }
}
