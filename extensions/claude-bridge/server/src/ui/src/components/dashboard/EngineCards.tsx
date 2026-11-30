import { useEffect, useRef, useState } from 'preact/compat'
import type { ComponentChildren } from 'preact'
import type { DashboardEngine } from '../../../../shared/dashboard-engines'
import { api } from '../../services/api-client'
import { dashboardEngines } from '../../signals/engines'
import { ptySessions } from '../../signals/server'
import { StatusCard } from './StatusCard'
import { CodexAccountCard } from './CodexAccountCard'
import { UsageBars } from './UsageBars'
import styles from './CodexAccountCard.module.css'

export function engineCardState(engine: DashboardEngine): 'ok' | 'warning' | 'error' {
  if (engine.account.error || !engine.cli.available) return 'error'
  return engine.enabled && engine.runnable && engine.account.loggedIn ? 'ok' : 'warning'
}

export function engineInventoryItems(engine: DashboardEngine) {
  return [
    { label: 'CLI', value: engine.cli.available ? 'Installed' : (engine.cli.reason ?? 'Not installed') },
    { label: 'Version', value: engine.cli.version ?? '—' },
    {
      label: 'Sign-in',
      value: engine.account.error
        ? 'Check failed'
        : engine.account.loggedIn === null
          ? 'Unknown'
          : engine.account.loggedIn
            ? 'Signed in'
            : 'Not signed in',
    },
  ]
}

function EngineControls({ engine, refresh }: { engine: DashboardEngine; refresh: () => Promise<void> }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toggle = async (enabled: boolean) => {
    setSaving(true)
    setError(null)
    try {
      await api.setEngineEnabled(engine.id, enabled)
      await refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div class={styles.pending}>
      <label class={styles.hint}>
        <input
          type="checkbox"
          checked={engine.enabled}
          disabled={saving}
          onChange={(e) => void toggle(e.currentTarget.checked)}
        />{' '}
        Enabled
      </label>
      {error && (
        <div class={styles.error} role="alert">
          {error}
        </div>
      )}
      {!engine.runnable && (
        <div class={styles.hint}>Execution awaits the ACP driver (AG-7). Enabling this engine does not start it.</div>
      )}
      <div class={styles.hint}>
        Models:{' '}
        {engine.capabilities.models === 'pending'
          ? 'No data yet — AG-13'
          : engine.capabilities.models === 'history'
            ? 'See the model table below'
            : 'Available in the client model selector'}
      </div>
      <div class={styles.hint}>
        Default model: {engine.capabilities.models === 'pending' ? 'No data yet' : 'Managed in the client'}
      </div>
      {engine.capabilities.quotas === 'pending' && <UsageBars usage={null} emptyLabel="Quotas: No data yet — AG-13" />}
      <div class={styles.hint}>
        Usage:{' '}
        {engine.capabilities.usage === 'pending' ? 'No data yet — AG-13' : 'See the charts below; filter by engine'}
      </div>
      <div class={styles.hint}>
        Proxy / TLS:{' '}
        {engine.capabilities.settings === 'shared' ? 'Shared server Configuration' : 'Driver support pending — AG-7'}
      </div>
    </div>
  )
}

export function EngineCards({
  renderClaude,
}: {
  renderClaude: (
    engine: DashboardEngine,
    controls: ComponentChildren,
    refresh: () => Promise<void>,
  ) => ComponentChildren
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
      setError(null)
    } catch (err) {
      if (request === seq.current) setError((err as Error).message)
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
      renderClaude={renderClaude}
    />
  )
}

export function EngineCardsView({
  engines,
  loading,
  error,
  refresh,
  renderClaude,
}: {
  engines: DashboardEngine[]
  loading: boolean
  error: string | null
  refresh: (force?: boolean) => Promise<void>
  renderClaude: (
    engine: DashboardEngine,
    controls: ComponentChildren,
    refresh: () => Promise<void>,
  ) => ComponentChildren
}) {
  if (!engines.length)
    return (
      <StatusCard
        icon="fa-solid fa-robot"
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
        <div class={styles.error} role="alert">
          Engine refresh failed: {error}
        </div>
      )}
      {engines.map((engine) => {
        const controls = <EngineControls engine={engine} refresh={() => refresh()} />
        if (engine.cli.available && engine.capabilities.login === 'claude-terminal')
          return (
            <div key={engine.id} style={{ display: 'contents' }}>
              {renderClaude(engine, controls, () => refresh(true))}
            </div>
          )
        if (engine.cli.available && engine.capabilities.login === 'codex-device')
          return (
            <CodexAccountCard
              key={engine.id}
              title={engine.displayName}
              version={engine.cli.version}
              enabled={engine.enabled}
              activeSessions={ptySessions.value.filter((s) => s.engine === engine.id).length}
              footer={controls}
            />
          )
        return (
          <StatusCard
            key={engine.id}
            icon="fa-solid fa-robot"
            title={engine.displayName}
            status={engineCardState(engine)}
            items={engineInventoryItems(engine)}
            action={{
              icon: 'fa-solid fa-rotate',
              label: `Refresh ${engine.displayName}`,
              onClick: () => void refresh(true),
            }}
          >
            {engine.account.error && (
              <div class={styles.error} role="alert">
                {engine.account.error}
              </div>
            )}
            {engine.capabilities.login === 'pending' && (
              <div class={styles.pending}>
                <label class={styles.hint}>
                  Sign-in link
                  <input class={styles.codeInput} type="url" disabled placeholder="Available after ACP login (AG-8)" />
                </label>
                <label class={styles.hint}>
                  Authorization code
                  <input class={styles.codeInput} disabled placeholder="No code requested" autoComplete="off" />
                </label>
                <button class={styles.loginBtn} type="button" disabled>
                  Sign in — awaits ACP login (AG-8)
                </button>
              </div>
            )}
            {controls}
          </StatusCard>
        )
      })}
    </>
  )
}
