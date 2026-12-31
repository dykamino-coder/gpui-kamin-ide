import { action } from '../shared/controls'
import type { ServerConsole } from './server-console'
import styles from './Terminal.module.css'

const LABEL = {
  idle: 'Terminal',
  connecting: 'Connecting...',
  connected: 'Running',
  disconnected: 'Disconnected',
  error: 'Error',
}

/** The console's state and what restores it. */
export function ConsoleToolbar({ terminal }: { terminal: ServerConsole }) {
  const { status, error } = terminal.state.value
  const ended = status === 'disconnected' || status === 'error'
  return (
    <div class={styles.toolbar}>
      <div class={styles.toolbarLeft}>
        <span
          class={styles.statusDot}
          data-status={status === 'connecting' ? undefined : ended ? 'disconnected' : status}
        />
        <span>{error || LABEL[status]}</span>
      </div>
      <div class={styles.toolbarRight}>
        {status === 'connected' && (
          <button class={action.compact} onClick={() => terminal.redraw()} title="Force TUI redraw (SIGWINCH)">
            <i class="fa-solid fa-arrows-rotate" />
            Refresh
          </button>
        )}
        {ended && (
          <button class={action.compact} onClick={() => terminal.reconnect()}>
            <i class="fa-solid fa-rotate" />
            Reconnect
          </button>
        )}
      </div>
    </div>
  )
}
