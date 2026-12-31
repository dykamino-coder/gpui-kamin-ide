import type { JSX } from 'preact'
import { parseTodos, todoCounts, type TodoItem } from '@kamin/bridge-contracts/todo-view'
import { StatusRow } from '../../right-panel/StatusRow'

export function TodoWriteRender({ input }: { input: { todos?: unknown } }): JSX.Element {
  const todos = parseTodos(input?.todos)
  if (typeof todos === 'string') return <div role="note">{todos}</div>
  const { completed, inProgress } = todoCounts(todos)

  return (
    <div style="padding:8px 4px">
      <div style="font-size:12.3px;color:var(--text-muted);padding:2px 10px 6px">
        <i class="fas fa-list-check" style="margin-right:7px;font-size:14px" />
        Plan · {completed}/{todos.length} done{inProgress > 0 ? ` · ${inProgress} in progress` : ''}
      </div>
      <div style="display:flex;flex-direction:column;gap:1px">
        {todos.map((t, i) => <TodoRow key={i} todo={t} />)}
      </div>
    </div>
  )
}

function TodoRow({ todo }: { todo: TodoItem }): JSX.Element {
  const label = todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content
  return <StatusRow status={todo.status} label={label} empty="(no description)" />
}
