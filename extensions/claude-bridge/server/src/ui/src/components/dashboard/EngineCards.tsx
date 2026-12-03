import { useEffect, useRef, useState } from 'preact/compat'
import type { DashboardEngine } from '../../../../shared/dashboard-engines'
import { normalizeAccountSnapshot } from '../../../../shared/engine-account-snapshot'
import { api } from '../../services/api-client'
import {
  dashboardEngines,
  engineAccountsEventAt,
  engineInventoryState,
  requestedTerminalCommand,
} from '../../signals/engines'
import { ptySessions } from '../../signals/server'
import { StatusCard } from './StatusCard'
import { confirmSignOut, DeviceAccountDetails, useDeviceAccount } from './CodexAccountCard'
import styles from './EngineCards.module.css'
import { navigateToConsole } from '../../router'

export function engineCardState(engine: DashboardEngine): 'ok' | 'warning' | 'error' {
  if (engine.account.error || !engine.cli.available) return 'error'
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
    { label: 'Version', value: engine.cli.version ?? '—' },
    { label: 'Active sessions', value: String(activeSessions) },
  ]
}

export function EngineIcon({ engine, size = 24 }: { engine: DashboardEngine; size?: number }) {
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
  // Every engine shows the same rows, so the cards line up; a value the engine
  // does not report (yet) is a dash.
  return rows.map((row) => ({ label: row.label, value: row.value || '—' }))
}

function timestamp(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** Registry drivers supply the data; every engine uses this same account view. */
export function EngineAccountBlock({ engine }: { engine: DashboardEngine }) {
  const snapshot = normalizeAccountSnapshot(
    engine.details?.accountSnapshot ?? { email: null, plan: null, windows: [], observedAt: null, errors: [] },
    engine.account,
    engine.cli,
  )
  const limits = [
    ...(snapshot?.windows.map((window) => ({
      ...window,
      expired: !!window.resetsAt && Date.parse(window.resetsAt) <= Date.now(),
      missing: false as const,
    })) ?? []),
    ...(snapshot?.notReported?.map((window) => ({ ...window, missing: true as const })) ?? []),
  ].sort((a, b) => Number(a.label === '5-hour limit') - Number(b.label === '5-hour limit'))
  const items = [
    { label: 'Email', value: snapshot?.email ?? '—' },
    { label: 'Plan', value: snapshot?.plan ?? '—' },
    ...(snapshot?.tokenExpiresAt ? [{ label: 'Token expires', value: timestamp(snapshot.tokenExpiresAt) }] : []),
    ...(snapshot?.signInExpiresAt ? [{ label: 'Sign-in ends', value: timestamp(snapshot.signInExpiresAt) }] : []),
    ...engineDetailItems(engine),
  ]
  return (
    <>
      <div class={styles.limits} aria-label={`${engine.displayName} limits`}>
        {limits.map((window) =>
          window.missing ? (
            <div key={window.id} class={styles.reset} title={window.detail}>
              {window.label} — not reported by {window.cli}
            </div>
          ) : (
            <div key={window.id} class={styles.limit}>
              <div class={styles.limitHeading}>
                <strong>{window.label}</strong>
                <span>{window.usedPercent}% used</span>
              </div>
              <div class={styles.scope}>
                {window.scope}
                {window.expired
                  ? ' · Reset passed · Previous observation'
                  : window.stale
                    ? ' · Previous observation'
                    : ''}
              </div>
              <div
                class={styles.track}
                role="progressbar"
                aria-label={`${window.label}: ${window.scope}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={window.usedPercent}
              >
                <span
                  style={{
                    width: `${Math.max(0, Math.min(100, window.usedPercent))}%`,
                    ...(window.expired ? { background: 'var(--text-secondary)', opacity: 0.4 } : {}),
                  }}
                />
              </div>
              <div class={styles.reset}>
                Resets {window.resetsAt ? timestamp(window.resetsAt) : window.resetText || 'not reported by CLI'}
              </div>
            </div>
          ),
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
        {snapshot.credits && (
          <p class={styles.scope}>
            Credits:{' '}
            {snapshot.credits.unlimited
              ? 'Unlimited'
              : (snapshot.credits.balance ?? (snapshot.credits.hasCredits ? 'Available' : 'None'))}
          </p>
        )}
        {snapshot?.errors.map((error) => (
          <p key={error} class={styles.error} role="alert">
            {error}
          </p>
        ))}
        <div class={styles.observed}>Observed {snapshot?.observedAt ? timestamp(snapshot.observedAt) : '—'}</div>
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
  setEnabled = api.setEngineEnabled,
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
  return (
    <section class={styles.card} data-engine-card={engine.id} aria-label={engine.displayName}>
      <StatusCard
        icon={<EngineIcon engine={engine} />}
        iconColor={engine.color}
        title={engine.displayName}
        status={engineCardState(engine)}
        items={engineInventoryItems(engine, ptySessions.value.filter((s) => s.engine === engine.id).length)}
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
              <i
                class={device.busy ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-right-from-bracket'}
                aria-hidden="true"
              />
              Sign out
            </button>
          ) : account.loggedIn === null && engine.details?.accountSnapshot?.windows.length ? null : (
            <button
              class={styles.signIn}
              data-engine-sign-in
              data-primary={true}
              type="button"
              disabled={!canLogin || device.busy || !!device.view.pending}
              onClick={login}
            >
              <i
                class={device.busy ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-right-to-bracket'}
                aria-hidden="true"
              />
              Sign in with {engine.displayName}
            </button>
          )}
          <div class={styles.enabled}>
            <span>Enabled</span>
            <button
              type="button"
              role="switch"
              aria-checked={engine.enabled}
              aria-label={`Enable ${engine.displayName}`}
              class={styles.switch}
              disabled={saving}
              onClick={() => void toggle()}
            >
              <span />
            </button>
          </div>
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
  const seq = useRef(0)
  const full = useRef(0)
  const requests = useRef(new Map<string, number>())
  const applied = useRef(new Map<string, number>())
  const enableWrites = useRef(new Map<string, number>())
  const mutations = useRef(new Set<string>())
  const mounted = useRef(true)
  const setEnabled: SetEnabled = async (id, enabled) => {
    enableWrites.current.set(id, ++seq.current)
    mutations.current.add(id)
    try {
      await api.setEngineEnabled(id, enabled)
      dashboardEngines.value = dashboardEngines.value.map((entry) => (entry.id === id ? { ...entry, enabled } : entry))
    } finally {
      mutations.current.delete(id)
      enableWrites.current.set(id, ++seq.current)
    }
  }
  const refresh = async (force = false, engine?: string) => {
    const request = ++seq.current
    if (engine) requests.current.set(engine, request)
    else full.current = request
    const current = (id: string) =>
      mounted.current &&
      !mutations.current.has(id) &&
      (requests.current.get(id) ?? 0) <= request &&
      full.current <= request
    try {
      const result = await api.getEngines(force, engine)
      if (!mounted.current) return
      const updates = result.engines
        .filter((entry) => {
          if (engine && entry.id !== engine) return false
          const previous = dashboardEngines.value.find((known) => known.id === entry.id)
          const observed = Date.parse(entry.details?.accountSnapshot?.observedAt ?? '')
          const known = Date.parse(previous?.details?.accountSnapshot?.observedAt ?? '')
          // Cached observations keep their original time. A later poll must not
          // cancel a fresher forced reply, regardless of completion order.
          if (Number.isFinite(observed) && Number.isFinite(known) && observed !== known) return observed > known
          return request >= (applied.current.get(entry.id) ?? 0)
        })
        .map((entry) => {
          applied.current.set(entry.id, Math.max(request, applied.current.get(entry.id) ?? 0))
          const previous = dashboardEngines.value.find((known) => known.id === entry.id)
          // Enablement is a separate write: retain it when a read crosses a save.
          return previous && (mutations.current.has(entry.id) || (enableWrites.current.get(entry.id) ?? 0) > request)
            ? { ...entry, enabled: previous.enabled }
            : entry
        })
      dashboardEngines.value = [
        ...dashboardEngines.value.map((entry) => updates.find((updated) => updated.id === entry.id) ?? entry),
        ...updates.filter((entry) => !dashboardEngines.value.some((known) => known.id === entry.id)),
      ]
      engineInventoryState.value = 'ready'
      setError(null)
    } catch (err) {
      if (dashboardEngines.value.length) {
        const reason = `Engine refresh failed: ${(err as Error).message}`
        dashboardEngines.value = dashboardEngines.value.map((entry) =>
          (!engine || entry.id === engine) && current(entry.id)
            ? { ...entry, account: { ...entry.account, error: reason } }
            : entry,
        )
      } else if (!engine && mounted.current && full.current === request) {
        setError((err as Error).message)
        engineInventoryState.value = 'error'
      }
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
