import { ENGINE_OBSERVATION_GROUPS, type DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { normalizeAccountSnapshot, type EngineAccountSnapshot } from '@kamin/bridge-contracts/engine-account-snapshot'

/** Each branch replaces an entire source group, including absent optional fields. */
export function mergeEngineObservation(
  previous: DashboardEngine | undefined,
  next: DashboardEngine,
): DashboardEngine | undefined {
  const accepted = ENGINE_OBSERVATION_GROUPS.filter((group) => {
    const at = Date.parse(next.observedAt?.[group] ?? '')
    const known = Date.parse(previous?.observedAt?.[group] ?? '')
    return Number.isFinite(at) && (!Number.isFinite(known) || at > known)
  })
  if (!previous && !ENGINE_OBSERVATION_GROUPS.every((group) => accepted.includes(group))) return undefined
  const result = { ...(previous ?? next), observedAt: { ...previous?.observedAt }, details: { ...previous?.details } }
  for (const group of accepted) {
    result.observedAt[group] = next.observedAt![group]
    switch (group) {
      case 'auth': {
        result.account = next.account
        const source =
          next.details && 'authSnapshot' in next.details ? next.details.authSnapshot : next.details?.accountSnapshot
        result.details.authSnapshot = source
          ? {
              email: source.email,
              plan: source.plan,
              tokenExpiresAt: source.tokenExpiresAt,
              signInExpiresAt: source.signInExpiresAt,
            }
          : undefined
        break
      }
      case 'quotas':
        result.details.quotaSnapshot =
          next.details && 'quotaSnapshot' in next.details ? next.details.quotaSnapshot : next.details?.accountSnapshot
        result.details.quotas = next.details?.quotas
        result.details.quotasAt = next.details?.quotasAt
        break
      case 'settings':
        result.enabled = next.enabled
        break
      case 'statistics':
        result.details.usage = next.details?.usage
        result.details.statisticsError = next.details?.statisticsError
        break
      case 'models':
        result.details.models = next.details?.models
        break
      case 'defaultModel':
        result.details.defaultModel = next.details?.defaultModel
        break
      case 'cli':
        result.cli = next.cli
        break
      case 'network':
        result.details.network = next.details?.network
        break
    }
  }
  result.details.accountSnapshot = projectAccountSnapshot(result)
  return result
}

export function projectAccountSnapshot(engine: DashboardEngine): EngineAccountSnapshot {
  const quota = engine.details?.quotaSnapshot
  const auth = engine.details?.authSnapshot
  // Never spread the previous presentation: omitted fields must disappear.
  return normalizeAccountSnapshot(
    {
      ...quota,
      email: auth?.email ?? null,
      plan: auth?.plan ?? quota?.plan ?? null,
      tokenExpiresAt: auth?.tokenExpiresAt,
      signInExpiresAt: auth?.signInExpiresAt,
      windows: quota?.windows ?? [],
      observedAt: quota?.observedAt ?? null,
      errors: [...(quota?.errors ?? []), ...(engine.details?.statisticsError ? [engine.details.statisticsError] : [])],
      state: undefined,
    },
    engine.account,
    engine.cli,
  )
}
