import { compactNumber } from '@kamin/bridge-contracts/number-format'
import { memo } from 'preact/compat'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { selectTokenId } from '../../signals/ui'
import { ask, tell } from '../../signals/ask'
import { messageOf } from '../../utils/formatters'
import { userColor } from '../../utils/user-colors'
import { api } from '../../services/api-client'
import type { UserSummary } from '../../services/api-client'
import { NoUsers } from './NoUsers'
import {
  refreshUsers,
  statsBuilding,
  subscribeUserStats,
  users,
  usersError,
  usersLoaded,
} from '../../signals/users-stats'
import { dashboardEngines, readEnginesOnce } from '../../signals/engines'
import styles from './RightSidebar.module.css'
import { costLines, engineTokensTooltip } from './user-engine-lines'
import { loadSort, saveSort, SORT_LABELS, sortedNames, totalTokens, type SortMode } from './user-sort'

const engineColor = (id: string): string =>
  dashboardEngines.value.find((engine) => engine.id === id)?.color ?? 'var(--text-muted)'

function userInitial(name: string): string {
  return name.charAt(0).toUpperCase()
}

function timeAgo(iso: string | null): string {
  if (!iso) return ''
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return `${d}d ago`
}

const UserRow = memo(function UserRow({ u, mode }: { u: UserSummary; mode: SortMode }) {
  const total = totalTokens(u)
  const period = mode === 'tokens7d' ? u.periodTokens?.d7 : mode === 'tokens30d' ? u.periodTokens?.d30 : undefined
  const handleDelete = async (e: MouseEvent) => {
    e.stopPropagation()
    const agreed = await ask({
      title: 'Delete requests?',
      text: `All requests from “${u.userName}” will be deleted. This cannot be undone.`,
      action: 'Delete',
    })
    if (!agreed) return
    try {
      await api.deleteByFilter({ userName: u.userName })
    } catch (error) {
      return tell('The requests were not deleted', messageOf(error))
    }
    void refreshUsers()
  }
  return (
    <button class={styles.userCard} onClick={() => selectTokenId(u.userName)} title={u.userName}>
      <div class={styles.avatar} style={{ background: userColor(u.userName) }}>
        {userInitial(u.userName)}
      </div>
      <div class={styles.userInfo}>
        <div class={styles.userNameRow}>
          <span class={styles.userName}>{u.userName.toUpperCase()}</span>
          {u.activeSessions > 0 && (
            <span class={styles.activeBadge}>
              <span class={styles.activeDot} /> {u.activeSessions}
            </span>
          )}
        </div>
        <div class={styles.userMeta}>
          <span class={styles.userMetaItem} title="User inputs">
            <i class="fa-solid fa-keyboard" />
            {u.totalInputs}
          </span>
          {period !== undefined ? (
            <span class={styles.userMetaItem} title={`${SORT_LABELS[mode]}: ${period.toLocaleString()}`}>
              <i class="fa-solid fa-coins" />
              {compactNumber(period)}
            </span>
          ) : (
            total > 0 && (
              <span class={styles.userMetaItem} title={engineTokensTooltip(u, total)}>
                <i class="fa-solid fa-coins" />
                {compactNumber(total)}
              </span>
            )
          )}
          {u.contextTokens > 0 && (
            <span
              class={styles.userMetaItem}
              title={`Real conversation context: ${u.contextTokens.toLocaleString()}`}
              style={{ color: 'var(--accent-purple)' }}
            >
              <i class="fa-solid fa-layer-group" />
              {compactNumber(u.contextTokens)}
            </span>
          )}
          {costLines(u).map((line) => (
            <span
              key={line.engine}
              class={styles.userMetaItem}
              title={line.tooltip}
              style={{ color: 'var(--accent-green)' }}
            >
              <i class={styles.engineDot} style={{ background: engineColor(line.engine) }} />
              {line.text}
            </span>
          ))}
        </div>
        {u.lastSeen && <div class={styles.userTime}>{timeAgo(u.lastSeen)}</div>}
      </div>
      <button class={styles.deleteBtn} onClick={(e) => void handleDelete(e)} title={`Delete ${u.userName} requests`}>
        <i class="fa-solid fa-trash-can" />
      </button>
    </button>
  )
})

export function RightSidebar() {
  useEffect(() => subscribeUserStats(), [])
  const data = users.value
  useEffect(readEnginesOnce, [data]) // again with the next list, if it failed
  const [mode, setMode] = useState<SortMode>(loadSort)
  const [order, setOrder] = useState<string[]>([])

  const byName = useMemo(() => new Map(data.map((u) => [u.userName, u])), [data])
  // Keep the frozen order; drop vanished users, append new ones in sort order.
  const shown = useMemo(() => {
    const kept = order.filter((n) => byName.has(n))
    const known = new Set(kept)
    const added = sortedNames(
      data.filter((u) => !known.has(u.userName)),
      mode,
    )
    return [...kept, ...added]
  }, [order, byName, data, mode])
  const fresh = useMemo(() => sortedNames(data, mode), [data, mode])
  const stale = shown.length > 0 && shown.some((n, i) => n !== fresh[i])

  // First data and every explicit mode change apply the sort immediately.
  useEffect(() => {
    if (order.length === 0 && data.length > 0) setOrder(fresh)
  }, [data.length])

  // The roster served during the one-time statistics build carries no numbers:
  // apply the sort again once the real numbers arrive.
  const building = statsBuilding.value
  const [sawBuild, setSawBuild] = useState(false)
  useEffect(() => {
    if (building != null) setSawBuild(true)
    else if (sawBuild && data.length > 0) {
      setSawBuild(false)
      setOrder(fresh)
    }
  }, [building, data])

  const pickMode = (next: SortMode) => {
    setMode(next)
    saveSort(next)
    setOrder(sortedNames(data, next))
  }

  return (
    <aside class={styles.sidebar}>
      <div class={styles.header}>
        <i class={`fa-solid fa-users ${styles.headerIcon}`} />
        <span class={styles.headerTitle}>Users</span>
        {data.length > 0 && <span class={styles.headerCount}>{data.length}</span>}
      </div>
      {data.length > 0 && (
        <div class={styles.sortBar}>
          <label class={styles.sortLabel}>
            Sort
            <select
              class={styles.sortSelect}
              value={mode}
              onChange={(e) => pickMode((e.currentTarget as HTMLSelectElement).value as SortMode)}
              aria-label="Sort users"
            >
              {(Object.keys(SORT_LABELS) as SortMode[]).map((m) => (
                <option key={m} value={m}>
                  {SORT_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
          {building != null && (
            <span class={styles.sortLabel} role="status" title="Statistics are being prepared after an upgrade">
              Preparing stats… {building}%
            </span>
          )}
          {building == null && stale && (
            <button
              class={styles.resortBtn}
              onClick={() => setOrder(fresh)}
              title="Apply the sort to the latest numbers"
            >
              <i class="fa-solid fa-arrows-rotate" /> Re-sort
            </button>
          )}
        </div>
      )}

      {data.length === 0 ? (
        <NoUsers />
      ) : (
        <div class={styles.list}>
          {shown.map((name) => (
            <UserRow key={name} u={byName.get(name)!} mode={mode} />
          ))}
        </div>
      )}
    </aside>
  )
}
