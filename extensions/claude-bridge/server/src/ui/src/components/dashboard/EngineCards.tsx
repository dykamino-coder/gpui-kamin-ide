import { useEffect, useRef, useState } from 'preact/compat'
import type { ComponentChildren } from 'preact'
import type { DashboardEngine } from '../../../../shared/dashboard-engines'
import { api } from '../../services/api-client'
import { dashboardEngines, engineInventoryState, requestedTerminalCommand } from '../../signals/engines'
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
      hint: engine.account.error ?? undefined,
      color: signedIn === null ? 'var(--text-secondary)' : signedIn ? 'var(--accent-green)' : 'var(--accent-yellow)',
    },
    { label: 'CLI', value: engine.cli.available ? 'Installed' : (engine.cli.reason ?? 'Not installed') },
    { label: 'Version', value: engine.cli.version ?? '—' },
    { label: 'Active sessions', value: String(activeSessions) },
  ]
}

export interface EngineAccountDetails {
  items?: { label: string; value: string; color?: string }[]
  content?: ComponentChildren
  quotaSummary?: string
}
type AccountDetails = (engine: DashboardEngine) => EngineAccountDetails | undefined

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
      // One line on every card, so the rows below stay level across cards: the
      // bucket with the least left, by name, and how many more there are; every
      // bucket with what it counts is in the tooltip and in Account details.
      label: 'Quotas',
      value: quotaSummary(data.quotas),
      title: data.quotas?.length
        ? [...engineQuotaItems(engine).map((q) => `${q.label}: ${q.value}`)].join('\n')
        : undefined,
    },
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
  return rows.map((row) => ({ label: row.label, value: row.value || '—', ...(row.title ? { title: row.title } : {}) }))
}

type Quota = NonNullable<NonNullable<DashboardEngine['details']>['quotas']>[number]
const quotaShare = (q: Quota) => (q.unit === '%' ? `${q.remaining}%` : `${q.remaining} / ${q.limit}${q.unit}`)

/** `Gemini 5h 42% · 3 more`: the bucket with the smallest share left. */
export function quotaSummary(quotas: readonly Quota[] | undefined): string | undefined {
  if (!quotas?.length) return undefined
  const lowest = quotas.reduce((a, b) => (b.remaining / b.limit < a.remaining / a.limit ? b : a))
  return `${lowest.label} ${quotaShare(lowest)}${quotas.length > 1 ? ` · ${quotas.length - 1} more` : ''}`
}

/** Each quota bucket with its name (and what it counts), as Account details lists them. */
export function engineQuotaItems(engine: DashboardEngine) {
  const quotas = engine.details?.quotas ?? []
  const at = engine.details?.quotasAt
  return [
    ...quotas.map((q) => ({
      label: q.description ? `${q.label} (${q.description})` : q.label,
      value: `${q.remaining} / ${q.limit}${q.unit} remaining`,
    })),
    // The age of the numbers, visible without hovering (touch, keyboard).
    ...(quotas.length && at ? [{ label: 'Quotas as of', value: new Date(at).toLocaleString() }] : []),
  ]
}

export function EngineCard({
  engine,
  refresh,
  accountDetails,
}: {
  engine: DashboardEngine
  refresh: () => Promise<void>
  accountDetails?: EngineAccountDetails
}) {
  const deviceLogin = engine.capabilities.login === 'device-code'
  const device = useDeviceAccount(deviceLogin && engine.cli.available && engine.runnable, engine)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const account =
    deviceLogin && (device.status || device.view.error)
      ? { loggedIn: device.status?.loggedIn ?? null, error: device.view.error?.message ?? null }
      : engine.account
  const inventory = { ...engine, account }
  const canLogin =
    engine.enabled &&
    engine.runnable &&
    engine.cli.available &&
    (deviceLogin ? device.view.canSignIn : !!engine.loginCommand)
  const refreshAll = async () => {
    setRefreshing(true)
    setError(null)
    try {
      await Promise.all([refresh(), device.refresh(true)])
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
      await api.setEngineEnabled(engine.id, !engine.enabled)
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
    !!logoutCommand &&
    engine.cli.available &&
    (deviceLogin ? device.view.canSignOut : engine.enabled && engine.runnable)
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
  const details = engineDetailItems(engine)
  const hasDetails = device.status?.loggedIn || accountDetails?.items?.length || accountDetails?.content
  const quotaItems = engineQuotaItems(engine)
  return (
    <section class={styles.card} data-engine-card={engine.id} aria-label={engine.displayName}>
      <StatusCard
        icon={<EngineIcon engine={engine} />}
        iconColor={engine.color}
        title={engine.displayName}
        status={engineCardState(inventory)}
        items={engineInventoryItems(inventory, ptySessions.value.filter((s) => s.engine === engine.id).length)}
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
          ) : (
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
        {details.length > 0 && (
          <dl class={`${styles.details} ${styles.summary}`}>
            {details.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                {/* One line per row on every card: a long value is cut with an
                    ellipsis and stays whole in the tooltip. */}
                <dd title={'title' in item ? item.title : item.value}>{item.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {(error || (!deviceLogin && account.error)) && (
          <p class={styles.error} role="alert">
            {error || account.error}
          </p>
        )}
        {deviceLogin && !device.status?.loggedIn && <DeviceAccountDetails account={device} />}
        <details class={styles.accountDetails}>
          <summary>
            <i class="fa-solid fa-circle-info" aria-hidden="true" /> Account details
          </summary>
          {!hasDetails && !quotaItems.length && <p>No data yet</p>}
          <dl class={styles.details}>
            {(deviceLogin ? device.view.items.filter((item) => item.label !== 'Status') : (accountDetails?.items ?? []))
              // An engine without an account view of its own lists its quota buckets by name.
              .concat(hasDetails ? [] : quotaItems)
              .map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
          </dl>
          {deviceLogin ? device.status?.loggedIn && <DeviceAccountDetails account={device} /> : accountDetails?.content}
        </details>
      </StatusCard>
    </section>
  )
}

export function EngineCards({
  accountDetails,
  refreshAccount,
}: {
  accountDetails?: AccountDetails
  refreshAccount?: (engine: DashboardEngine) => void
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const refresh = async (force = false) => {
    const request = ++seq.current
    try {
      const result = await api.getEngines(force)
      if (request !== seq.current) return
      dashboardEngines.value = result.engines
      engineInventoryState.value = 'ready'
      setError(null)
    } catch (err) {
      if (request === seq.current) {
        setError((err as Error).message)
        engineInventoryState.value = 'error'
      }
    } finally {
      if (request === seq.current) setLoading(false)
    }
  }
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 60_000)
    return () => {
      clearInterval(timer)
      ++seq.current
    }
  }, [])
  return (
    <EngineCardsView
      engines={dashboardEngines.value}
      loading={loading}
      error={error}
      refresh={refresh}
      accountDetails={accountDetails}
      refreshAccount={refreshAccount}
    />
  )
}

export function EngineCardsView({
  engines,
  loading,
  error,
  refresh,
  accountDetails,
  refreshAccount,
}: {
  engines: DashboardEngine[]
  loading: boolean
  error: string | null
  refresh: (force?: boolean) => Promise<void>
  accountDetails?: AccountDetails
  refreshAccount?: (engine: DashboardEngine) => void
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
            engine={engine}
            refresh={async () => {
              refreshAccount?.(engine)
              await refresh(true)
            }}
            accountDetails={accountDetails?.(engine)}
          />
        ))}
      </div>
    </>
  )
}
