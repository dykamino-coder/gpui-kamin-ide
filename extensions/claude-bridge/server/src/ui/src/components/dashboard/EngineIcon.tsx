import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'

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
