import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import styles from './EngineCards.module.css'
import { accountItems, accountLimits, accountSnapshotOf, shortTimestamp, timestamp } from './engine-facts'

type LimitWindow = ReturnType<typeof accountLimits>['reported'][number]

/** One reported limit as a ring. Its caption is short; the full scope and state are in the tooltip. */
function LimitRing({ window }: { window: LimitWindow }) {
  const reset = window.resetsAt ? timestamp(window.resetsAt) : window.resetText || 'not reported by CLI'
  const age = window.expired ? ' · Reset passed · Previous observation' : window.stale ? ' · Previous observation' : ''
  return (
    <div
      class={styles.limit}
      title={`${window.label} · ${window.scope} · ${window.usedPercent}% used · Resets ${reset}${age}`}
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
        {window.scope.replace(/^(?!All )(.+) models$/, '$1')}
        {age && <span class={styles.srOnly}>{age}</span>}
      </div>
      <div class={styles.reset}>
        Resets {window.resetsAt ? shortTimestamp(window.resetsAt) : window.resetText || 'not reported'}
      </div>
    </div>
  )
}

const NO_LIMITS: Record<string, string> = {
  'signed-out': 'Sign in to view limits',
  'request-error': 'Limits request failed; see reason below',
}

function Limits({ engine }: { engine: DashboardEngine }) {
  const snapshot = accountSnapshotOf(engine)
  const { reported, missing } = accountLimits(snapshot)
  const known = reported.length > 0 || missing.length > 0
  return (
    <div class={styles.limits} aria-label={`${engine.displayName} limits`}>
      {known && (
        <div class={styles.rings}>
          {reported.map((window) => (
            <LimitRing key={window.id} window={window} />
          ))}
          {missing.length > 0 && (
            // Fills the free columns to the right of the rings; a full row when none are free.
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
      {!known && snapshot.state !== 'cli-unavailable' && (
        <p class={styles.scope}>{NO_LIMITS[snapshot.state ?? ''] ?? 'No limit windows reported by CLI'}</p>
      )}
      {snapshot.usageAllowed === false && <p class={styles.scope}>Ordinary usage is not allowed</p>}
      {snapshot.reached?.map((limit) => (
        <p key={limit.scope} class={styles.scope}>
          {limit.scope}: limit reached ({limit.reason})
        </p>
      ))}
      {snapshot.errors.map((error) => (
        <p key={error} class={styles.error} role="alert">
          {error}
        </p>
      ))}
    </div>
  )
}

/** Registry drivers supply the data; every engine uses this same account view. */
export function EngineAccountBlock({ engine }: { engine: DashboardEngine }) {
  return (
    <>
      <Limits engine={engine} />
      <details class={styles.accountDetails}>
        <summary>
          <i class="fa-solid fa-circle-info" aria-hidden="true" /> Account & engine details
        </summary>
        <dl class={styles.details}>
          {accountItems(engine).map((item) => (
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
