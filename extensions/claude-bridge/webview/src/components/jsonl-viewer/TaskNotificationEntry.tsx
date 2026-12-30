import { plainNotice } from '@kamin/bridge-client/chat-view'
import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { isKnownTaskStatus, parseHookWake, parseTaskNotification } from '@kamin/bridge-contracts/task-notification'
import { CollapsibleBlock } from './CollapsibleBlock'
import { JsonlToolResult } from './JsonlToolResult'

export function TaskNotificationEntry({ text }: { text: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  const task = parseTaskNotification(text)
  const wake = parseHookWake(text)
  if (!task && !wake) return <div class="task-notification"><CollapsibleBlock label="Task update" content={text} color="var(--text-secondary)" /></div>
  return (
    <div class="task-notification">
      <Button size="bare" class="task-notification-header" aria-expanded={open} onClick={() => setOpen(!open)}>
        <i class={`fas ${task ? 'fa-list-check' : 'fa-bolt'}`} aria-hidden="true" />
        <span class="task-notification-summary">{task ? plainNotice(task.tool, 'Task') : plainNotice(wake!.summary, 'Hook update')}</span>
        {task && <span class={`task-notification-status${isKnownTaskStatus(task.status) ? ` ${task.status}` : ''}`}>{task.status.replace(/[_-]/g, ' ')}</span>}
        <i class={`fas fa-chevron-${open ? 'down' : 'right'}`} aria-hidden="true" />
      </Button>
      {open && !task && <div class="task-notification-details"><p style="white-space:pre-wrap;overflow-wrap:anywhere">{wake!.text}</p></div>}
      {open && task && <div class="task-notification-details">
        <p>{task.summary}</p>
        <code>{task.taskId}</code>
        {task.result !== undefined && <JsonlToolResult content={task.result} isError={task.status === 'failed'} initiallyExpanded />}
        {task.fields.length > 0 && <dl>{task.fields.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
      </div>}
    </div>
  )
}
