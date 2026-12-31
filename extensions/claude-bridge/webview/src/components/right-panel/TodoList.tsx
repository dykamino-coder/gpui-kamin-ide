import type { JSX } from 'preact'
import { memo } from 'preact/compat'
import type { TodoItem } from '@kamin/bridge-client/transcript'
import { activeTodos } from '../../signals/todos'
import { EmptyState } from '../ui/EmptyState'
import { StatusRow } from './StatusRow'
import styles from './StatusRow.module.css'

/** Mirrors PlanList visual style but reflects the LAST TodoWrite call.
 *  Whole list is overwritten on each TodoWrite, so we just render the
 *  snapshot — no merge logic needed. */
export function TodoList(): JSX.Element {
  const snap = activeTodos.value
  if (!snap) return <EmptyState title="No todos yet." />

  return (
    <div style="display:flex;flex-direction:column;height:100%">
      <header class={styles.head}>
        {snap.completed} of {snap.total} done{snap.inProgress > 0 && ` · ${snap.inProgress} in progress`}
      </header>
      <div class={styles.list}>
        {todoRows(snap.items)}
      </div>
    </div>
  )
}

// Keep long lists searchable while the browser skips layout outside the viewport.
// A write recreates every item, so compare the displayed fields in small groups.
const GROUP_SIZE = 20
function todoRows(items: TodoItem[]): JSX.Element[] {
  if (items.length <= 100) return items.map((item, i) => <TodoRow key={i} item={item} />)
  const groups = []
  for (let i = 0; i < items.length; i += GROUP_SIZE) {
    groups.push(<TodoGroup key={i} items={items.slice(i, i + GROUP_SIZE)} />)
  }
  return groups
}

const TodoGroup = memo(function TodoGroup({ items }: { items: TodoItem[] }) {
  return (
    <div style={`display:flex;flex-direction:column;gap:1px;flex:none;content-visibility:auto;contain-intrinsic-height:auto ${items.length * 37}px`}>
      {items.map((item, i) => <TodoRow key={i} item={item} />)}
    </div>
  )
}, (a, b) => a.items.length === b.items.length && a.items.every((item, i) => {
  const next = b.items[i]!
  return item.content === next.content && item.status === next.status && item.activeForm === next.activeForm
}))

function TodoRow({ item }: { item: TodoItem }): JSX.Element {
  const label = item.status === 'in_progress' && item.activeForm ? item.activeForm : item.content
  const tip = item.activeForm && item.activeForm !== item.content ? item.content : undefined
  return <StatusRow status={item.status} label={label} empty="(empty)" tip={tip} />
}
