// What an engine's card says about it, in the same words for every engine.
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { normalizeAccountSnapshot } from '@kamin/bridge-contracts/engine-account-snapshot'

/** A fact the engine's CLI did not give: said as such on every engine's card. */
const NOT_KNOWN = 'Not known'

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

export function timestamp(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** Day, month and minutes: the ring caption is narrow; the full value stays in the tooltip. */
export function shortTimestamp(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function accountSnapshotOf(engine: DashboardEngine) {
  return normalizeAccountSnapshot(
    engine.details?.accountSnapshot ?? { email: null, plan: null, windows: [], observedAt: null, errors: [] },
    engine.account,
    engine.cli,
  )
}

/** The limit windows of the account, the 5-hour one last: those the CLI reported and those it did not. */
export function accountLimits(snapshot: ReturnType<typeof accountSnapshotOf>) {
  const short = (window: { label: string }) => Number(window.label === '5-hour limit')
  return {
    reported: snapshot.windows
      .map((window) => ({ ...window, expired: !!window.resetsAt && Date.parse(window.resetsAt) <= Date.now() }))
      .sort((a, b) => short(a) - short(b)),
    missing: [...(snapshot.notReported ?? [])].sort((a, b) => short(a) - short(b)),
  }
}

/** The rows under "Account & engine details". */
export function accountItems(engine: DashboardEngine) {
  const snapshot = accountSnapshotOf(engine)
  return [
    { label: 'Email', value: snapshot.email ?? NOT_KNOWN },
    { label: 'Plan', value: snapshot.plan ?? NOT_KNOWN },
    ...(snapshot.tokenExpiresAt ? [{ label: 'Token expires', value: timestamp(snapshot.tokenExpiresAt) }] : []),
    ...(snapshot.signInExpiresAt ? [{ label: 'Sign-in ends', value: timestamp(snapshot.signInExpiresAt) }] : []),
    ...engineDetailItems(engine),
  ]
}
