import type { JSX } from 'preact'
import { parseTodos, todoCounts, type TodoItem } from '@kamin/bridge-contracts/todo-view'
import { STATUS_STYLES } from '../../right-panel/status-styles'

export function TodoWriteRender({ input }: { input: { todos?: unknown } }): JSX.Element {
  const todos = parseTodos(input?.todos)
  if (typeof todos === 'string') return <div role="note">{todos}</div>
  const { completed, inProgress } = todoCounts(todos)

  return (
    <div style="padding:6px 0">
      <div style="font-size:var(--fs-xs);color:var(--text-muted);padding:2px 2px 6px">
        <i class="fas fa-list-check" style="margin-right:6px;color:var(--accent-purple)" />
        Plan · {completed}/{todos.length} done{inProgress > 0 ? ` · ${inProgress} in progress` : ''}
      </div>
      <div style="display:flex;flex-direction:column;gap:3px">
        {todos.map((t, i) => <TodoRow key={i} todo={t} />)}
      </div>
    </div>
  )
}

function TodoRow({ todo }: { todo: TodoItem }): JSX.Element {
  const { icon, accent, strike } = STATUS_STYLES[todo.status]
  const label = todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content
  const textColor = todo.status === 'pending' ? 'var(--text-subtext)' : STATUS_STYLES[todo.status].text

  return (
    <div style="display:flex;align-items:flex-start;gap:8px;padding:4px 6px;border-radius:var(--radius-xs);background:var(--tint-surface-soft)">
      <i class={icon} style={`color:${accent};font-size:13px;margin-top:2px;flex-shrink:0`} />
      <span style={`font-size:var(--fs-sm);color:${textColor};line-height:1.45;${strike ? 'text-decoration:line-through;text-decoration-color:var(--tint-green-border)' : ''}`}>
        {label || <span style="color:var(--text-disabled);font-style:italic">(no description)</span>}
      </span>
    </div>
  )
}
