// A user's chats with their counters: download or delete one.

import { useEffect, useMemo, useState } from 'preact/compat'
import { ask, tell } from '../../signals/ask'
import { TOKEN_KEY } from '../../services/http'
import { messageOf } from '../../utils/formatters'
import { createJsonlDownloader } from '../../utils/jsonl-download'
import { BuildProgress } from './BuildProgress'
import { engineFilter, EngineFilterTabs, engineLabel } from './engine'
import { cellStyle, TokenSessionRow } from './TokenSessionRow'
import { TokenSessions } from './token-sessions'

const headStyle = {
  ...cellStyle,
  color: 'var(--text-muted)',
  fontWeight: 500,
  textAlign: 'left' as const,
  borderBottom: '1px solid var(--border-primary)',
  fontSize: 11,
  textTransform: 'uppercase' as const,
  letterSpacing: '0.04em',
}
const numberHeadStyle = { ...headStyle, textAlign: 'right' as const }

const DELETE_QUESTION = {
  title: 'Delete chat?',
  text: 'This chat will be deleted from the server with all its files, for every engine it used. This cannot be undone. What it cost stays in the statistics.',
  action: 'Delete',
}

interface TokenSessionsListProps {
  tokenId: string
  onCountChange?: (count: number) => void
}

export function TokenSessionsList({ tokenId, onCountChange }: TokenSessionsListProps) {
  const engine = engineFilter.value
  const list = useMemo(() => new TokenSessions(tokenId, engine), [tokenId, engine])
  useEffect(() => {
    list.open()
    return () => list.close()
  }, [list])

  const total = list.total.value
  useEffect(() => {
    if (total !== null) onCountChange?.(total)
  }, [total])

  const [downloadBusy, setDownloadBusy] = useState(false)
  const downloader = useMemo(() => createJsonlDownloader(setDownloadBusy), [tokenId])
  useEffect(() => {
    setDownloadBusy(false)
    return () => downloader.dispose()
  }, [downloader])

  async function download(sessionId: string) {
    try {
      await downloader.start(sessionId, localStorage.getItem(TOKEN_KEY))
    } catch (error) {
      tell('Download failed', messageOf(error))
    }
  }

  async function remove(sessionId: string) {
    if (!(await ask(DELETE_QUESTION))) return
    try {
      await list.remove(sessionId)
    } catch (error) {
      tell('The chat was not deleted', messageOf(error))
    }
  }

  const rows = list.rows.value
  const loading = list.loading.value
  const building = list.building.value
  const error = list.error.value
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <EngineFilterTabs />
      </div>
      {building != null && <BuildProgress pct={building} />}
      {loading && building == null && !rows && <div style={{ padding: 16, color: 'var(--text-muted)' }}>Loading…</div>}
      {error && <div style={{ padding: 12, color: 'var(--accent-red)', fontSize: 12 }}>{error}</div>}
      {rows?.length === 0 && (
        <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
          {engine === 'all' ? 'No sessions for this token yet.' : `No ${engineLabel(engine)} sessions for this token.`}
        </div>
      )}
      {rows && rows.length > 0 && (
        <div style={{ maxHeight: 520, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
              <tr>
                <th style={headStyle}>Title / ID</th>
                <th style={headStyle}>Folder</th>
                <th style={headStyle}>Engine / Model</th>
                <th style={numberHeadStyle}>Last Activity</th>
                <th style={numberHeadStyle}>User</th>
                <th style={numberHeadStyle}>Asst</th>
                <th style={numberHeadStyle} title="Number of /compact actions that forked off this session">
                  Compacts
                </th>
                <th
                  style={numberHeadStyle}
                  title="Real text size: sum of every compact snapshot + current context (matches client progress bars across the whole conversation)"
                >
                  Context
                </th>
                <th
                  style={numberHeadStyle}
                  title="Total tokens flowed through API: input + cache_read + cache_write + output, summed over all turns"
                >
                  Total
                </th>
                <th style={numberHeadStyle}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((session) => (
                <TokenSessionRow
                  key={session.sessionId}
                  session={session}
                  downloadBusy={downloadBusy}
                  onDownload={() => download(session.sessionId)}
                  onDelete={() => remove(session.sessionId)}
                />
              ))}
            </tbody>
          </table>
          {list.next.value && (
            <div style={{ padding: 10, textAlign: 'center' }}>
              <button
                type="button"
                onClick={() => list.more()}
                disabled={loading}
                style={{
                  padding: '4px 14px',
                  borderRadius: 4,
                  border: '1px solid var(--border-primary)',
                  background: 'transparent',
                  color: 'var(--text-secondary)',
                  cursor: loading ? 'default' : 'pointer',
                  fontSize: 12,
                }}
              >
                {loading ? 'Loading…' : 'Show more'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
