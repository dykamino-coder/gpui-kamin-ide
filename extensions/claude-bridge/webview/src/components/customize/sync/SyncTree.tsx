//! Один вход Tab на всё дерево. Фокус остаётся на контейнере, даже когда
//! активный файл уходит за пределы окна или исчезает при обновлении.
import type { JSX } from 'preact'
import { useId, useLayoutEffect, useMemo, useState } from 'preact/hooks'
import { Button } from '../../ui/Button'
import { useRowWindow } from '../useRowWindow'
import { formatSize, type SelectedFile, type SyncTreePayload } from './sync-format'
import { smallTree, treeIndex, type TreeRow } from './tree-index'
import styles from './SyncTree.module.css'

interface Props {
  data: SyncTreePayload
  onSelect: (sel: SelectedFile) => void
  selectedAbs: string | null
}

const rowHeight = 26
const top = (i: number) => i * rowHeight

export function SyncTree({ data, onSelect, selectedAbs }: Props): JSX.Element {
  const id = useId()
  const [openSmall] = useState(() => smallTree(data))
  const [overrides, setOverrides] = useState(() => new Map<string, boolean>())
  const { rows, positions } = useMemo(() => treeIndex(data, openSmall, overrides), [data, openSmall, overrides])
  const [cursor, setCursor] = useState({ row: rows[0], offset: 0 })
  let candidate: TreeRow | undefined = cursor.row
  while (candidate && !positions.has(candidate.path)) candidate = candidate.parent
  const active = candidate ? positions.get(candidate.path)! : 0
  const row = rows[active]
  function move(index: number, y: number) {
    const next = Math.max(0, Math.min(index, rows.length - 1))
    setCursor({ row: rows[next], offset: top(next) - y })
  }
  const view = useRowWindow(rows.length, rowHeight, top,
    height => top(active) - Math.max(0, Math.min(cursor.offset, height - rowHeight)),
    (y, height) => {
      const first = Math.ceil(y / rowHeight)
      const last = Math.floor((y + height) / rowHeight) - 1
      move(Math.max(first, Math.min(last, active)), y)
    })
  useLayoutEffect(() => {
    if (row !== cursor.row || top(active) - view.y !== cursor.offset) move(active, view.y)
  }, [row, active, view.y])

  function activate(item: TreeRow) {
    if (!item.folder) onSelect({ absPath: item.path, label: item.label })
    else if (item.expanded !== undefined) setOverrides(new Map(overrides).set(item.path, !item.expanded))
  }

  function keyDown(event: KeyboardEvent) {
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return
    let next = active
    switch (event.key) {
      case 'ArrowUp': next--; break
      case 'ArrowDown': next++; break
      case 'Home': next = 0; break
      case 'End': next = rows.length - 1; break
      case 'ArrowRight':
        if (row.expanded) next++
        else if (row.expanded === false) activate(row)
        break
      case 'ArrowLeft':
        if (row.expanded) activate(row)
        else if (row.parent) next = positions.get(row.parent.path)!
        break
      case 'Enter':
      case ' ':
        if (!event.repeat) activate(row)
        break
      default: return
    }
    event.preventDefault()
    if (next !== active) move(next, view.y)
  }

  return (
    <div role="tree" aria-label="Synced files" tabIndex={0} class={styles.tree}
      aria-activedescendant={row && `${id}-${active}`} ref={view.ref} onScroll={view.onScroll} onKeyDown={keyDown}>
      <div role="none" style={{ height: view.before }} />
      {rows.slice(view.start, view.end).map((item, i) => {
        const index = view.start + i
        const icon = !item.folder ? 'file' : item.title === 'User-level' && !item.parent ? 'user' : 'folder'
        return (
          <Button size="bare" key={item.path} id={`${id}-${index}`} role="treeitem" tabIndex={-1}
            class={styles.row} title={item.title} data-active={active === index ? 'yes' : undefined}
            aria-level={item.level} aria-posinset={item.position} aria-setsize={item.siblings}
            aria-expanded={item.expanded} aria-selected={item.folder ? undefined : item.path === selectedAbs}
            style={{ height: rowHeight, paddingLeft: Math.min(14 * (item.level - 1), 70) }}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              view.ref.current?.focus({ preventScroll: true })
              move(index, view.y)
              activate(item)
            }}>
            <i aria-hidden="true" class={item.expanded === undefined ? '' : `fas fa-chevron-${item.expanded ? 'down' : 'right'}`} />
            <i aria-hidden="true" class={`fas fa-${icon} ${item.folder ? styles.folder : ''}`} />
            <span class={styles.name}>{item.name}</span>
            {!item.folder && <span class={styles.size}>{formatSize(item.size)}</span>}
          </Button>
        )
      })}
      <div role="none" style={{ height: view.after }} />
    </div>
  )
}
