import { useEffect, useRef, useState } from 'preact/compat'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { dashboardEngines, engineAccountsEventAt, refreshEngineSnapshots } from '../../signals/engines'
import { pollWhileShown } from '../../services/shown-poll'
import { EngineCard, type SetEnabled } from './EngineCard'
import { StatusCard } from './StatusCard'
import styles from './EngineCards.module.css'

export function EngineCards() {
  const accountEvent = engineAccountsEventAt.value
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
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
    const stop = pollWhileShown(() => refresh(), 60_000)
    return () => {
      stop()
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (accountEvent) void refresh()
  }, [accountEvent])
  return <EngineCardsView engines={dashboardEngines.value} loading={loading} error={error} refresh={refresh} />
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
