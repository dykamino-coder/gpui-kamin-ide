import { useEffect, useRef, useState } from 'preact/compat'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { normalizeAccountSnapshot } from '@kamin/bridge-contracts/engine-account-snapshot'
import {
  dashboardEngines,
  engineAccountsEventAt,
  refreshEngineSnapshots,
  saveEngineEnabled,
  requestedTerminalCommand,
} from '../../signals/engines'
import { ptySessions, serverStatus } from '../../signals/server'
import { chatDiskItem } from './chat-disk'
import { StatusCard } from './StatusCard'
import { confirmSignOut, DeviceAccountDetails, useDeviceAccount } from './CodexAccountCard'
import styles from './EngineCards.module.css'
import { navigateToConsole } from '../../router'

/** A fact the engine's CLI did not give: said as such on every engine's card. */
export const NOT_KNOWN = 'Not known'

export function engineCardState(engine: DashboardEngine): 'ok' | 'warning' | 'error' {
  if (engine.account.error || !engine.cli.available) return 'error'
  if (engine.cli.warning) return 'warning'
  return engine.enabled && engine.runnable && engine.account.loggedIn ? 'ok' : 'warning'
}

export function engineInventoryItems(engine: DashboardEngine, activeSessions = 0) {
  const signedIn = engine.account.error ? null : engine.account.loggedIn
  return [
    {
      label: 'Status',
      value: signedIn === null ? 'Unknown' : signedIn ? 'Signed in' : 'Not signed in',
      color: signedIn === null ? 'var(--text-secondary)' : signedIn ? 'var(--accent-green)' : 'var(--accent-yellow)',
    },
    { label: 'CLI', value: engine.cli.available ? 'Installed' : (engine.cli.reason ?? 'Not installed') },
    { label: 'Version', value: engine.cli.version ?? NOT_KNOWN },
    ...(engine.cli.warning ? [{ label: 'CLI warning', value: engine.cli.warning, color: 'var(--accent-yellow)' }] : []),
    { label: 'Active sessions', value: String(activeSessions) },
  ]
}

export function EngineIcon({ engine, size = 24 }: { engine: Pick<DashboardEngine, 'icon'>; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      style={{ display: 'block', flexShrink: 0 }}
      aria-hidden="true"
    >
      {engine.icon.paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  )
}

export function engineDetailItems(engine: DashboardEngine) {
  const data = engine.details ?? {}
  const rows = [
    { label: 'Models', value: data.models === undefined ? undefined : String(data.models) },
    { label: 'Default model', value: data.defaultModel },
    {
      label: 'Usage',
      value: data.usage
        ? `${(data.usage.inputTokens + data.usage.outputTokens).toLocaleString('en-US')} tokens today`
        : undefined,
    },
    {
      label: 'Network',
      value: data.network
        ? [
            `Proxy ${data.network.proxy ? 'on' : 'off'}`,
            ...(data.network.tlsVerify === undefined
              ? []
              : [`TLS verification ${data.network.tlsVerify ? 'on' : 'off'}`]),
          ].join(' · ')
        : undefined,
    },
  ]
  return rows.map((row) => ({ label: row.label, value: row.value || NOT_KNOWN }))
}

function timestamp(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** Day, month and minutes: the ring caption is narrow; the full value stays in the tooltip. */
function shortTimestamp(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function accountSnapshotOf(engine: DashboardEngine) {
  return normalizeAccountSnapshot(
    engine.details?.accountSnapshot ?? { email: null, plan: null, windows: [], observedAt: null, errors: [] },
    engine.account,
    engine.cli,
  )
}

/** Registry drivers supply the data; every engine uses this same account view. */
export function EngineAccountBlock({ engine }: { engine: DashboardEngine }) {
  const snapshot = accountSnapshotOf(engine)
  const limits = [
    ...(snapshot?.windows.map((window) => ({
      ...window,
      expired: !!window.resetsAt && Date.parse(window.resetsAt) <= Date.now(),
      missing: false as const,
    })) ?? []),
    ...(snapshot?.notReported?.map((window) => ({ ...window, missing: true as const })) ?? []),
  ].sort((a, b) => Number(a.label === '5-hour limit') - Number(b.label === '5-hour limit'))
  const reported = limits.flatMap((window) => (window.missing ? [] : [window]))
  const missing = limits.flatMap((window) => (window.missing ? [window] : []))
  const items = [
    { label: 'Email', value: snapshot?.email ?? NOT_KNOWN },
    { label: 'Plan', value: snapshot?.plan ?? NOT_KNOWN },
    ...(snapshot?.tokenExpiresAt ? [{ label: 'Token expires', value: timestamp(snapshot.tokenExpiresAt) }] : []),
    ...(snapshot?.signInExpiresAt ? [{ label: 'Sign-in ends', value: timestamp(snapshot.signInExpiresAt) }] : []),
    ...engineDetailItems(engine),
  ]
  return (
    <>
      <div class={styles.limits} aria-label={`${engine.displayName} limits`}>
        {(reported.length > 0 || missing.length > 0) && (
          <div class={styles.rings}>
            {reported.map((window) => {
              const reset = window.resetsAt ? timestamp(window.resetsAt) : window.resetText || 'not reported by CLI'
              return (
                <div
                  key={window.id}
                  class={styles.limit}
                  title={`${window.label} · ${window.scope} · ${window.usedPercent}% used · Resets ${reset}${window.expired ? ' · Reset passed · Previous observation' : window.stale ? ' · Previous observation' : ''}`}
                >
                  <strong>
                    {window.label.replace(/ limit$/, '')}
                    {/ limit$/.test(window.label) && <span class={styles.srOnly}> limit</span>}
                  </strong>
                  <div
                    class={styles.ring}
                    role="progressbar"
                    aria-label={`${window.label}: ${window.scope}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={window.usedPercent}
                  >
                    <svg viewBox="0 0 36 36" aria-hidden="true">
                      <circle class={styles.ringTrack} cx="18" cy="18" r="15.5" />
                      <circle
                        class={styles.ringValue}
                        cx="18"
                        cy="18"
                        r="15.5"
                        pathLength={100}
                        stroke-dasharray={`${Math.max(0, Math.min(100, window.usedPercent))} 100`}
                        style={window.expired ? { stroke: 'var(--text-secondary)', opacity: 0.4 } : undefined}
                      />
                    </svg>
                    <span class={styles.ringPercent}>
                      {window.usedPercent}%<span class={styles.srOnly}> used</span>
                    </span>
                  </div>
                  <div class={styles.scope}>
                    {/* The ring caption stays short; the full scope and state are in the tooltip. */}
                    {window.scope.replace(/^(?!All )(.+) models$/, '$1')}
                    {(window.expired || window.stale) && (
                      <span class={styles.srOnly}>
                        {window.expired ? ' · Reset passed · Previous observation' : ' · Previous observation'}
                      </span>
                    )}
                  </div>
                  <div class={styles.reset}>
                    Resets {window.resetsAt ? shortTimestamp(window.resetsAt) : window.resetText || 'not reported'}
                  </div>
                </div>
              )
            })}
            {missing.length > 0 && (
              // Fills the free columns to the right of the gauges; a full row when none are free.
              <div class={styles.missing} style={{ gridColumn: `${(reported.length % 4) + 1} / -1` }}>
                {missing.map((window) => (
                  <div key={window.id} class={styles.reset} title={window.detail}>
                    {window.label} — not reported by {window.cli}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {!limits.length && snapshot.state !== 'cli-unavailable' && (
          <p class={styles.scope}>
            {snapshot.state === 'signed-out'
              ? 'Sign in to view limits'
              : snapshot.state === 'request-error'
                ? 'Limits request failed; see reason below'
                : 'No limit windows reported by CLI'}
          </p>
        )}
        {snapshot.usageAllowed === false && <p class={styles.scope}>Ordinary usage is not allowed</p>}
        {snapshot.reached?.map((limit) => (
          <p key={limit.scope} class={styles.scope}>
            {limit.scope}: limit reached ({limit.reason})
          </p>
        ))}
        {snapshot?.errors.map((error) => (
          <p key={error} class={styles.error} role="alert">
            {error}
          </p>
        ))}
      </div>
      <details class={styles.accountDetails}>
        <summary>
          <i class="fa-solid fa-circle-info" aria-hidden="true" /> Account & engine details
        </summary>
        <dl class={styles.details}>
          {items.map((item) => (
            <div key={item.label}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  )
}

type SetEnabled = (id: DashboardEngine['id'], enabled: boolean) => Promise<void>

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
  const toggle = async () => {
    setSaving(true)
    setError(null)
    try {
      await setEnabled(engine.id, !engine.enabled)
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
  const logout = () => {
    if (!canLogout || !logoutCommand) return
    // The device account asks in its own signOut, the same question.
    if ('account' in logoutCommand) {
      void device.signOut()
      return
    }
    if (!confirmSignOut(engine.displayName)) return
    requestedTerminalCommand.value = { engine: engine.id, command: logoutCommand.launch }
    navigateToConsole()
  }
  const signedIn = !!account.loggedIn
  const observedAt = accountSnapshotOf(engine)?.observedAt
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
            type="button"
            role="switch"
            aria-checked={engine.enabled}
            aria-label={`Enable ${engine.displayName}`}
            title={engine.enabled ? 'Enabled' : 'Disabled'}
            class={styles.switch}
            disabled={saving}
            onClick={() => void toggle()}
          >
            <span />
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
              class={styles.signIn}
              data-engine-sign-out
              data-primary={false}
              type="button"
              disabled={!canLogout || device.busy}
              onClick={logout}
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
              class={styles.signIn}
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

export function EngineCards() {
  const accountEvent = engineAccountsEventAt.value
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  const setEnabled: SetEnabled = saveEngineEnabled
  const refresh = async (force = false, engine?: string) => {
    try {
      await refreshEngineSnapshots(force, engine)
      if (mounted.current) setError(null)
    } catch (err) {
      if (mounted.current) setError((err as Error).message)
    } finally {
      if (mounted.current) setLoading(false)
    }
  }
  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = setInterval(() => void refresh(), 60_000)
    return () => {
      clearInterval(timer)
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (accountEvent) void refresh()
  }, [accountEvent])
  return (
    <EngineCardsView
      engines={dashboardEngines.value}
      loading={loading}
      error={error}
      refresh={refresh}
      setEnabled={setEnabled}
    />
  )
}

export function EngineCardsView({
  engines,
  loading,
  error,
  refresh,
  setEnabled,
}: {
  engines: DashboardEngine[]
  loading: boolean
  error: string | null
  refresh: (force?: boolean, engine?: string) => Promise<void>
  setEnabled?: SetEnabled
}) {
  if (!engines.length)
    return (
      <StatusCard
        icon="fa-solid fa-microchip"
        title="Engines"
        status={error ? 'error' : 'warning'}
        items={[{ label: 'Status', value: loading ? 'Loading engines…' : (error ?? 'No engines registered') }]}
        action={{
          icon: 'fa-solid fa-rotate',
          label: 'Retry loading engines',
          onClick: () => void refresh(true),
          loading,
        }}
      />
    )
  return (
    <>
      {error && (
        <p class={styles.error} role="alert">
          Engine refresh failed: {error}
        </p>
      )}
      <div class={styles.grid}>
        {engines.map((engine) => (
          <EngineCard
            key={engine.id}
            setEnabled={setEnabled}
            engine={
              error ? { ...engine, account: { ...engine.account, error: `Engine refresh failed: ${error}` } } : engine
            }
            refresh={async () => {
              await refresh(true, engine.id)
            }}
          />
        ))}
      </div>
    </>
  )
}
