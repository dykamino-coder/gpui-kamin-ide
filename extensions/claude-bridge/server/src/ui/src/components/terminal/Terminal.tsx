import { Strip } from '../shared/Strip'
import { action } from '../shared/controls'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import '@xterm/xterm/css/xterm.css'
import '@kamin/bridge-ui/terminal-console/console.css'
import { CONSOLE_SHELL } from '@kamin/bridge-contracts/dashboard-engines'
import { api } from '../../services/api-client'
import { dashboardEngines, refreshEngineSnapshots, requestedTerminalCommand } from '../../signals/engines'
import { codexAccountEventAt } from '../../signals/server'
import { EngineIcon } from '../dashboard/EngineIcon'
import { ConsoleAccount } from './ConsoleAccount'
import { ConsoleToolbar } from './ConsoleToolbar'
import { ConsoleWelcome } from './ConsoleWelcome'
import { ServerConsole } from './server-console'
import { ShellGroup } from './ShellGroup'
import styles from './Terminal.module.css'
import {
  engineAccountAction,
  quickCommands,
  terminalEngines,
  type QuickCommand,
  type TerminalEngine,
} from './quick-commands'
import { pollWhileShown } from '../../services/shown-poll'

const INVENTORY_REFRESH_MS = 30_000

export function Terminal() {
  const containerRef = useRef<HTMLDivElement>(null)
  const terminal = useMemo(() => new ServerConsole(), [])
  const { status, notice, hasOutput } = terminal.state.value
  const engines = terminalEngines(dashboardEngines.value)
  // Picked by a click or by a launch; until then the first engine is shown.
  const [picked, setPicked] = useState<TerminalEngine | null>(null)
  const selected = engines.find(({ id }) => id === picked) ?? engines[0]
  const [account, setAccount] = useState({ shown: false, busy: false, error: '' })

  useEffect(() => terminal.attach(containerRef.current!), [])

  useEffect(() => {
    const refresh = () => void refreshEngineSnapshots().catch(() => {})
    refresh()
    return pollWhileShown(refresh, INVENTORY_REFRESH_MS)
  }, [])

  // The engine of the running CLI was switched off on the server.
  useEffect(() => {
    if (terminal.engine && terminal.engine !== selected?.id) terminal.exit()
  }, [selected?.id])

  // A command asked for on another page waits until its engine is known.
  const requested = requestedTerminalCommand.value
  useEffect(() => {
    if (!requested || !engines.some(({ id }) => id === requested.engine)) return
    requestedTerminalCommand.value = null
    pick(requested.engine)
    terminal.launch({ ...requested, notice: null })
  }, [requested, dashboardEngines.value])

  function pick(id: TerminalEngine) {
    setPicked(id)
    if (id === selected?.id) return
    terminal.exit()
    setAccount({ shown: false, busy: false, error: '' })
  }

  function run(command: QuickCommand) {
    if ('exit' in command) return terminal.exit()
    if (!selected) return
    if ('account' in command) return void runAccountAction(selected.id, command.account)
    // The inventory may change its order: the CLI's engine stays the shown one.
    setPicked(selected.id)
    terminal.launch({ engine: selected.id, command: command.launch, notice: command.notice ?? null })
  }

  async function runAccountAction(engine: TerminalEngine, action: 'login' | 'logout') {
    setAccount({ shown: true, busy: true, error: '' })
    let error = ''
    try {
      await engineAccountAction(engine, action, api)
    } catch (thrown) {
      error = (thrown as Error).message
    }
    setAccount(({ shown }) => ({ shown, busy: false, error }))
    codexAccountEventAt.value = Date.now()
  }

  return (
    <div class={styles.container}>
      <ConsoleToolbar terminal={terminal} />

      <div class={styles.quickActions} role="group" aria-label="Terminal actions">
        <ShellGroup
          disabled={status === 'connecting'}
          onOpen={() => terminal.launch({ command: CONSOLE_SHELL.launch, engine: '', notice: null })}
        />
        {engines.length > 0 && (
          <div role="group" aria-label="Terminal engine" class={`${action.group} ${styles.engineSwitch}`}>
            <Strip />
            {engines.map((entry) => (
              <button
                type="button"
                class={action.option}
                key={entry.id}
                aria-pressed={selected?.id === entry.id}
                onClick={() => pick(entry.id)}
              >
                <EngineIcon engine={entry} size={14} />
                {entry.displayName}
              </button>
            ))}
          </div>
        )}
        {quickCommands(selected).map((command) => (
          <button
            key={command.label}
            class={action.compact}
            disabled={!('exit' in command) && (account.busy || status === 'connecting' || !selected?.cli.available)}
            onClick={() => run(command)}
            title={command.label}
          >
            <i class={command.icon} aria-hidden="true" />
            {command.label}
          </button>
        ))}
      </div>

      {notice && <div class={styles.notice}>{notice}</div>}
      {account.shown && selected && (
        <ConsoleAccount
          engine={selected}
          error={account.error}
          onClose={() => setAccount((now) => ({ ...now, shown: false }))}
        />
      )}

      <div class={styles.terminalWrapper} ref={containerRef} />

      {(status === 'idle' || (status === 'connected' && !hasOutput)) && <ConsoleWelcome engine={selected} />}
      {status === 'connecting' && (
        <div class={styles.overlay}>
          <div class={styles.overlayMessage}>
            <i class="fa-solid fa-spinner fa-spin" />
            Connecting to terminal...
          </div>
        </div>
      )}
    </div>
  )
}
