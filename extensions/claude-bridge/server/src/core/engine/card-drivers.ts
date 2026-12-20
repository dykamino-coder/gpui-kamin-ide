import type { EngineAdminDriver, EngineAuthObservation } from './admin-driver'
import type { ClaudeAuthResult } from './engine-auth'
import type { EngineCardDetails } from '@kamin/bridge-contracts/dashboard-engines'
import { DEFAULT_SESSION_MODEL } from '../config'
import { tlsVerificationEnabled } from '../proxy/outbound-tls'
import { antigravitySnapshot, claudeSnapshot, codexSnapshot } from './account-snapshot'
import { accountRequestError } from './account-error'
import { observationTime } from './observation'

async function network(claude = false): Promise<EngineCardDetails> {
  const { injectProxyEnv } = await import('../config/settings')
  const env = { ...process.env } as Record<string, string>
  injectProxyEnv(env)
  const tlsVerify = claude ? tlsVerificationEnabled() : undefined
  const value = {
    proxy: !!(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy),
    // Only the Claude upstream goes through the Bridge proxy; the other CLIs make
    // their own connections, so the Bridge does not know their TLS setting.
    ...(tlsVerify === undefined ? {} : { tlsVerify }),
  }
  return { network: value, observedAt: { network: observationTime() } }
}

// Local account metadata is part of the same auth observation. Reusing the
// monitor's cached result must reuse both the enriched data and its read time.
const claudeAccounts = new WeakMap<ClaudeAuthResult, Promise<EngineAuthObservation>>()

function claudeAccount(status: ClaudeAuthResult): Promise<EngineAuthObservation> {
  const cached = claudeAccounts.get(status)
  if (cached) return cached
  const read = (async () => {
    const { loadDashboardAccount } = await import('../dashboard/controllers/account')
    const account = status.loggedIn ? await loadDashboardAccount(false, status.account ?? {}) : {}
    return {
      loggedIn: status.loggedIn,
      error: null,
      observedAt: observationTime(),
      snapshot: claudeSnapshot(account, null),
    }
  })().catch((error: unknown) => {
    claudeAccounts.delete(status)
    throw error
  })
  claudeAccounts.set(status, read)
  return read
}

export const claudeCardDriver: EngineAdminDriver = {
  async account(fresh) {
    const monitor = (await import('./engine-auth')).claudeAuth()
    const status = await monitor.status({ fresh })
    return claudeAccount(status)
  },
  async details(fresh) {
    const defaultModel = DEFAULT_SESSION_MODEL
    const defaultModelAt = observationTime()
    const { captureUsage } = await import('../server/utils/usage-capture')
    // The inventory already awaited account(fresh); reuse that exact probe.
    const status = await (await import('./engine-auth')).claudeAuth().status()
    const usage = status.loggedIn ? await captureUsage(fresh) : null
    const quotasAt = usage?.observedAt ?? status.observedAt ?? observationTime()
    const connection = await network(true)
    return {
      defaultModel,
      accountSnapshot: claudeSnapshot({}, usage),
      ...connection,
      observedAt: { ...connection.observedAt, quotas: quotasAt, defaultModel: defaultModelAt },
    }
  },
}

export const codexCardDriver: EngineAdminDriver = {
  async account(fresh) {
    const runtime = (await import('../codex/codex-runtime')).codexRuntime()
    const status = await runtime.accountStatus({ fresh })
    return {
      loggedIn: status.checkFailed ? null : status.loggedIn,
      error: status.checkFailed ? (status.error?.message ?? 'ChatGPT account check failed') : null,
      observedAt: status.observedAt,
      snapshot: codexSnapshot(status, null),
    }
  },
  async details(fresh) {
    const runtime = (await import('../codex/codex-runtime')).codexRuntime()
    let usageError: string | undefined
    let quotasAt: string
    let modelsAt: string
    const [models, limits] = await Promise.all([
      runtime
        .recentModelObservation()
        .catch(() => null)
        .then((value) => {
          modelsAt = value?.observedAt ?? observationTime()
          return value
        }),
      (await import('./codex-admin-driver')).codexAccountDriver
        .limits(fresh)
        .catch((error) => {
          usageError = accountRequestError(error, 'Usage request')
          return null
        })
        .then((value) => {
          quotasAt = value ? new Date(value.readAt).toISOString() : observationTime()
          return value
        }),
    ])
    const { limitWindowLabel } = await import('../../shared/engine-rate-limits')
    const quotas = limits?.buckets.flatMap((b) =>
      [b.primary, b.secondary].flatMap((w, i) =>
        w
          ? [
              {
                label: [b.name, limitWindowLabel(w.windowMinutes, i ? 'Secondary' : 'Primary')]
                  .filter(Boolean)
                  .join(' '),
                remaining: 100 - w.usedPercent,
                limit: 100,
                unit: '%',
              },
            ]
          : [],
      ),
    )
    const defaultModel = models?.list.find((m) => m.isDefault)?.model
    const connection = await network()
    return {
      accountSnapshot: codexSnapshot({}, limits, usageError),
      ...(models ? { models: models.list.length } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(quotas?.length ? { quotas } : {}),
      ...connection,
      observedAt: { ...connection.observedAt, quotas: quotasAt!, models: modelsAt!, defaultModel: modelsAt! },
    }
  },
}

export const antigravityCardDriver: EngineAdminDriver = {
  async account(fresh) {
    const home = await import('../pty/antigravity-home')
    return { ...home.antigravityAccount(fresh), observedAt: home.antigravityAccountObservedAt() }
  },
  // The model list of the shared account (`agy models`), the model agy runs
  // when a chat names none (agy's `/model`, the source chats use too) and the
  // account's quota (agy's `/usage`). Usage reads are cached and awaited so
  // the card can report failures alongside the last successful observation.
  async details(fresh) {
    const [catalog, defaults, home, usage] = await Promise.all([
      import('../pty/antigravity-catalog'),
      import('../pty/antigravity-default-model'),
      import('../pty/antigravity-home'),
      import('../pty/antigravity-usage'),
    ])
    const signedOut = home.antigravityAccount().loggedIn === false
    // Quotas belong to the signed-in account: none once it is signed out.
    if (signedOut) usage.forgetAntigravityUsage()
    let modelObservation = catalog.antigravityModelObservation()
    let modelsAt = modelObservation?.observedAt ?? observationTime()
    let usageError: string | undefined
    if (!signedOut) {
      await usage.loadAntigravityUsage(fresh).catch((error) => {
        usageError = error instanceof Error ? error.message : 'Usage request failed'
      })
    }
    if (fresh) {
      const [list] = await Promise.all([
        catalog.loadAntigravityModelObservation(true).catch(() => null),
        signedOut ? null : defaults.loadAntigravityDefaultModel(true).catch(() => null),
      ])
      modelObservation = list ?? modelObservation
      modelsAt = modelObservation?.observedAt ?? modelsAt
    } else {
      if (!catalog.cachedAntigravityModels()) void catalog.loadAntigravityModels().catch(() => {})
      // Answers from its cache while fresh; a failure is not retried for 30 s.
      if (!signedOut) void defaults.loadAntigravityDefaultModel().catch(() => {})
    }
    const defaultObservation = defaults.antigravityDefaultModel()
    const defaultModel = defaultObservation?.id
    const defaultModelAt = defaultObservation?.observedAt ?? observationTime()
    const models = modelObservation?.models
    const quota = usage.lastAntigravityUsage()
    const snapshot = antigravitySnapshot(usage.lastAntigravityBuckets(), usageError)
    const quotasAt = snapshot.observedAt ?? home.antigravityAccountObservedAt() ?? observationTime()
    // Models as the chat's selector counts them: one per family, its effort
    // variants being levels of it (antigravity-models.ts).
    const families = models
      ? (await import('../pty/antigravity-models')).agyModelEntries(models, undefined).length
      : undefined
    const connection = await network()
    return {
      accountSnapshot: snapshot,
      ...(families !== undefined ? { models: families } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(quota ? { quotas: quota.buckets, quotasAt: quota.at } : {}),
      ...connection,
      observedAt: { ...connection.observedAt, quotas: quotasAt, models: modelsAt, defaultModel: defaultModelAt },
    }
  },
}
