import { switchButton } from '@kamin/bridge-ui/switch'
import { action } from '../shared/controls'
import { useEffect, useRef, useState } from 'preact/compat'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { saveEngineEnabled, requestedTerminalCommand } from '../../signals/engines'
import { ptySessions, serverStatus } from '../../signals/server'
import { navigateToConsole } from '../../router'
import { chatDiskItem } from './chat-disk'
import { confirmSignOut, DeviceAccountDetails, useDeviceAccount } from './CodexAccountCard'
import { accountSnapshotOf, engineCardState, engineInventoryItems, timestamp } from './engine-facts'
import { EngineIcon } from './EngineIcon'
import { EngineAccountBlock } from './EngineLimits'
import { StatusCard } from './StatusCard'
import styles from './EngineCards.module.css'

export type SetEnabled = (id: DashboardEngine['id'], enabled: boolean) => Promise<void>

export function EngineCard({
  engine,
  refresh,
  setEnabled = saveEngineEnabled,
}: {
  engine: DashboardEngine
  refresh: () => Promise<void>
  setEnabled?: SetEnabled
}) {
  const deviceLogin = engine.capabilities.login === 'device-code'
  const device = useDeviceAccount(deviceLogin && engine.cli.available && engine.runnable, engine, engine.account)
  const lastDevice = useRef<boolean | undefined>(undefined)
  useEffect(() => {
    const next = device.status?.loggedIn
    if (deviceLogin && next !== undefined && next !== lastDevice.current) {
      lastDevice.current = next
      if (next !== engine.account.loggedIn) void refresh()
    }
  }, [device.status?.loggedIn, engine.id])
  const busyIcon = (icon: string) => (device.busy ? 'fa-solid fa-spinner fa-spin' : icon)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const account = engine.account
  const canLogin =
    engine.enabled &&
    engine.runnable &&
    engine.cli.available &&
    (deviceLogin ? !account.loggedIn : !!engine.loginCommand)
  const refreshAll = async () => {
    setRefreshing(true)
    setError(null)
    try {
      await refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRefreshing(false)
    }
  }
  const toggle = async (enabled: boolean) => {
    setSaving(true)
    setError(null)
    try {
      await setEnabled(engine.id, enabled)
      await refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const login = () => {
    if (!canLogin) return
    if (deviceLogin) {
      void device.signIn()
      return
    }
    requestedTerminalCommand.value = { engine: engine.id, command: engine.loginCommand! }
    navigateToConsole()
  }
  // The engine's own Logout from its console commands: an account action
  // (device sign-in) or a CLI launch run in the console, as the console runs it.
  const logoutCommand = engine.console.commands.find(
    (command) =>
      ('account' in command && command.account === 'logout') || ('launch' in command && command.launch === 'logout'),
  )
  const canLogout =
    !!logoutCommand && engine.cli.available && (deviceLogin ? !!account.loggedIn : engine.enabled && engine.runnable)
  const logout = async () => {
    if (!canLogout || !logoutCommand) return
    // The device account asks in its own signOut, the same question.
    if ('account' in logoutCommand) {
      void device.signOut()
      return
    }
    if (!(await confirmSignOut(engine.displayName))) return
    requestedTerminalCommand.value = { engine: engine.id, command: logoutCommand.launch }
    navigateToConsole()
  }
  const signedIn = !!account.loggedIn
  const observedAt = accountSnapshotOf(engine).observedAt
  return (
    <section class={styles.card} data-engine-card={engine.id} aria-label={engine.displayName}>
      <StatusCard
        icon={<EngineIcon engine={engine} />}
        iconColor={engine.color}
        title={engine.displayName}
        status={engineCardState(engine)}
        items={[
          ...engineInventoryItems(engine, ptySessions.value.filter((s) => s.engine === engine.id).length),
          chatDiskItem(serverStatus.value?.chatDisk, engine.id),
          { label: 'Observed', value: observedAt ? timestamp(observedAt) : '—' },
        ]}
        titleExtra={
          <button
            {...switchButton(engine.enabled, saving, toggle)}
            aria-busy={saving}
            aria-label={`Enable ${engine.displayName}`}
            title={engine.enabled ? 'Enabled' : 'Disabled'}
            class="ade-switch"
          >
            <span class="ade-track" aria-hidden="true" />
          </button>
        }
        action={{
          icon: 'fa-solid fa-rotate',
          label: `Refresh ${engine.displayName}`,
          onClick: () => void refreshAll(),
          loading: refreshing || (deviceLogin && device.refreshing),
        }}
      >
        <div class={styles.actions}>
          {/* One account slot of one size on every card: sign in, or sign out once signed in. */}
          {signedIn ? (
            <button
              class={action.secondary}
              data-engine-sign-out
              data-primary={false}
              type="button"
              disabled={!canLogout || device.busy}
              onClick={() => void logout()}
            >
              <i class={busyIcon('fa-solid fa-right-from-bracket')} aria-hidden="true" />
              Sign out
            </button>
          ) : account.loggedIn === null && engine.details?.accountSnapshot?.windows.length ? null : !engine.enabled ? (
            // A switched-off engine says what sign-in needs instead of showing a dead button.
            <p class={styles.signInNote} data-engine-sign-in-note>
              Enable {engine.displayName} to sign in
            </p>
          ) : (
            <button
              class={action.primary}
              data-engine-sign-in
              data-primary={true}
              type="button"
              disabled={!canLogin || device.busy || !!device.view.pending}
              onClick={login}
            >
              <i class={busyIcon('fa-solid fa-right-to-bracket')} aria-hidden="true" />
              Sign in with {engine.displayName}
            </button>
          )}
        </div>
        {error && (
          <p class={styles.error} role="alert">
            {error}
          </p>
        )}
        {deviceLogin && engine.cli.available && <DeviceAccountDetails account={device} />}
        <EngineAccountBlock engine={engine} />
      </StatusCard>
    </section>
  )
}
