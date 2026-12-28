// One chat of a user's sessions list.

import type { ComponentChildren } from 'preact'
import { asEngine, EngineBadge } from './engine'
import { compactNumber, shortModel } from '@kamin/bridge-contracts/number-format'
import { folderName } from './stats-format'
import type { SessionRow } from './token-sessions'

export const cellStyle = { padding: '8px 12px', fontSize: 13, verticalAlign: 'middle' as const }

function NumberCell({ color, title, children }: { color: string; title: string; children: ComponentChildren }) {
  return (
    <td style={{ ...cellStyle, textAlign: 'right', fontFamily: 'var(--font-mono)', color }} title={title}>
      {children}
    </td>
  )
}

const buttonStyle = {
  background: 'transparent',
  border: '1px solid var(--border-secondary)',
  borderRadius: 7,
  padding: '3px 8px',
  fontSize: 12,
}

interface TokenSessionRowProps {
  session: SessionRow
  /** A download was just asked for: another waits. */
  downloadBusy: boolean
  onDownload: () => void
  onDelete: () => void
}

export function TokenSessionRow({ session: s, downloadBusy, onDownload, onDelete }: TokenSessionRowProps) {
  const shortId = s.sessionId.slice(0, 8)
  return (
    <tr style={{ borderBottom: '1px solid var(--border-secondary)' }}>
      <td style={{ ...cellStyle, maxWidth: 300, overflow: 'hidden' }} title={s.title || s.sessionId}>
        <div
          style={{
            color: 'var(--text-primary)',
            fontWeight: s.title ? 600 : 400,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {s.title || (
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-secondary)' }}>
              {shortId}…
            </span>
          )}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{shortId}</div>
      </td>
      <td
        style={{
          ...cellStyle,
          color: 'var(--accent-blue)',
          maxWidth: 200,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={s.folder ?? ''}
      >
        {folderName(s.folder)}
      </td>
      <td style={{ ...cellStyle, color: 'var(--text-secondary)' }}>
        <div style={{ display: 'flex', gap: 4, marginBottom: 2 }}>
          {(s.engines?.length ? s.engines : ['claude']).map((e) => (
            <EngineBadge key={e} engine={asEngine(e)} />
          ))}
        </div>
        {shortModel(s.model)}
      </td>
      <td style={{ ...cellStyle, textAlign: 'right', color: 'var(--text-muted)', fontSize: 12, whiteSpace: 'nowrap' }}>
        {new Date(s.lastActivityAt).toLocaleString()}
      </td>
      <NumberCell color="var(--accent-blue)" title="User messages">
        {s.userMessages}
      </NumberCell>
      <NumberCell color="var(--text-secondary)" title="Assistant messages">
        {s.assistantMessages}
      </NumberCell>
      <NumberCell color="var(--text-secondary)" title="Number of /compact actions that forked off this session">
        {s.compactCount}
      </NumberCell>
      <NumberCell
        color="var(--accent-purple)"
        title="Real conversation text: sum of every compact snapshot + current context"
      >
        {compactNumber(s.contextTokens)}
      </NumberCell>
      <NumberCell
        color="var(--text-secondary)"
        title="Cumulative API throughput: input + cache_read + cache_write + output across all turns"
      >
        {compactNumber(s.inTokens + s.cacheReadTokens + s.cacheWriteTokens + s.outTokens)}
      </NumberCell>
      <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
        <button
          onClick={onDownload}
          disabled={!s.jsonlAvailable || downloadBusy}
          title={
            downloadBusy
              ? 'Download requested — wait briefly before another export; cancel in browser Downloads'
              : s.jsonlAvailable
                ? 'Download JSONL'
                : 'JSONL file no longer on disk'
          }
          style={{
            ...buttonStyle,
            color: s.jsonlAvailable ? 'var(--accent-blue)' : 'var(--text-disabled)',
            cursor: s.jsonlAvailable ? 'pointer' : 'not-allowed',
            marginRight: 6,
          }}
        >
          <i class="fa-solid fa-download" />
        </button>
        <button
          onClick={onDelete}
          title="Delete chat"
          style={{ ...buttonStyle, color: 'var(--accent-red)', cursor: 'pointer' }}
        >
          <i class="fa-solid fa-trash" />
        </button>
      </td>
    </tr>
  )
}
