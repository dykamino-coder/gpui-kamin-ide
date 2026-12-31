import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { RunningCommand } from '@kamin/bridge-contracts/commands'
import { useBridge } from '../../hooks/useBridge'
import { askHost, canRead } from '../../lib/page-shown'

export const isCommandActive = (command: RunningCommand): boolean =>
  ['running', 'stopping', 'disconnected'].includes(command.status)

export function commandDuration(command: RunningCommand, now: number): string {
  const seconds = Math.max(0, Math.floor(((command.finishedAt ?? now) - command.startedAt) / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return `${hours ? `${hours}h ` : ''}${hours || minutes ? `${minutes}m ` : ''}${seconds % 60}s`
}

function commandStatus(command: RunningCommand): string {
  if (command.status === 'indeterminate') return 'Outcome unknown'
  if (command.pipesOpen) return 'Output still open'
  if (command.status === 'completed') return 'Completed'
  if (command.status === 'stopped') return 'Stopped'
  if (command.status === 'failed' && command.exitSignal) return `Failed (signal ${command.exitSignal})`
  if (command.status === 'failed') return command.exitCode != null ? `Failed (exit ${command.exitCode})` : 'Failed'
  if (command.status === 'stopping') return 'Stopping…'
  if (command.status === 'disconnected') return 'Reconnecting…'
  return 'Running'
}

// Mounted only while a card is visible and expanded. Output reads do not consume
// the agent's BashOutput cursor; closing the card stops both polling and events.
export function CommandOutput({ tabId, id, poll }: { tabId: string; id: string; poll: boolean }): JSX.Element {
  const bridge = useBridge()
  const [output, setOutput] = useState('')
  const tail = useRef<HTMLPreElement>(null)
  useEffect(() => { setOutput('') }, [bridge, tabId, id])
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    let received = false
    const off = bridge.onCommandOutput((tab, result) => {
      if (tab !== tabId || result.id !== id) return
      setOutput(result.output)
      received = true
      if (!poll) clearInterval(timer)
    })
    const read = () => { if (canRead()) askHost(() => bridge.commandAction(tabId, 'output', id)) }
    const refresh = () => {
      clearInterval(timer)
      if (document.hidden || (!poll && received)) return
      // Retry a lost final read, including when the card opened during reconnect.
      timer = setInterval(read, 1000)
      read()
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      off()
      clearInterval(timer)
    }
  }, [bridge, tabId, id, poll])
  useEffect(() => {
    if (tail.current) tail.current.scrollTop = tail.current.scrollHeight
  }, [output])
  return (
    <pre class={`commands-tail${output ? '' : ' commands-muted'}`} ref={tail}>
      {output || 'No output yet'}
    </pre>
  )
}

export function CommandCard({
  command,
  tabId,
  now,
}: {
  command: RunningCommand
  tabId: string
  now: number
}): JSX.Element {
  const bridge = useBridge()
  const [expanded, setExpanded] = useState(false)
  const active = isCommandActive(command)
  const title = command.description?.trim() || command.command.replace(/\s+/g, ' ').trim() || command.tool
  const status = commandStatus(command)
  return (
    <article class={`commands-card commands-${command.status}`}>
      <div class="commands-card-row">
        <Button size="bare"
          class="commands-disclosure"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} task: ${title}`}
          onClick={() => setExpanded(!expanded)}
        >
          <i class={`fas fa-caret-${expanded ? 'down' : 'right'} commands-chevron`} aria-hidden="true" />
          <span class="commands-title" title={title}>
            {title}
          </span>
          <span class="commands-timing">
            {command.status !== 'indeterminate' && <span class="commands-duration">{commandDuration(command, now)}</span>}
            {command.status !== 'running' && <span class="commands-status">{status}</span>}
          </span>
        </Button>
        {active && (
          <Button size="icon" variant="danger"
            class="commands-icon commands-stop"
            aria-label={`Stop task: ${title}`}
            title="Stop task"
            disabled={command.status !== 'running'}
            onClick={() => bridge.commandAction(tabId, 'stop', command.id)}
          >
            <i class="fas fa-stop" aria-hidden="true" />
          </Button>
        )}
      </div>
      {expanded && (
        <div class="commands-details">
          <pre class="commands-command">&gt; {command.command}</pre>
          <CommandOutput tabId={tabId} id={command.id} poll={active || command.pipesOpen === true} />
        </div>
      )}
    </article>
  )
}
