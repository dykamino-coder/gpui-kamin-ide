import type { EngineAdminDriver } from './admin-driver'
import type { EngineCardDetails } from '../../shared/dashboard-engines'
import { DEFAULT_SESSION_MODEL } from '../config'
import { tlsVerificationEnabled } from '../proxy/outbound-tls'

async function network(tlsVerify?: boolean): Promise<NonNullable<EngineCardDetails['network']>> {
  const { injectProxyEnv } = await import('../config/settings')
  const env = { ...process.env } as Record<string, string>
  injectProxyEnv(env)
  return {
    proxy: !!(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy),
    // Only the Claude upstream goes through the Bridge proxy; the other CLIs make
    // their own connections, so the Bridge does not know their TLS setting.
    ...(tlsVerify === undefined ? {} : { tlsVerify }),
  }
}

export const claudeCardDriver: EngineAdminDriver = {
  async account(fresh) {
    const status = await (await import('./engine-auth')).claudeAuth().status({ fresh })
    return {
      loggedIn: status.loggedIn,
      error: status.loggedIn === null ? 'Claude auth status check failed; try refreshing' : null,
    }
  },
  async details() {
    const { currentAccountLimits } = await import('../pty/account-limits')
    const windows = currentAccountLimits()?.windows
    return {
      defaultModel: DEFAULT_SESSION_MODEL,
      ...(windows?.length
        ? { quotas: windows.map((w) => ({ label: w.label, remaining: 100 - w.percent, limit: 100, unit: '%' })) }
        : {}),
      network: await network(tlsVerificationEnabled()),
    }
  },
}

export const codexCardDriver: EngineAdminDriver = {
  async account(fresh) {
    const status = await (await import('../codex/codex-runtime')).codexRuntime().accountStatus({ fresh })
    return {
      loggedIn: status.checkFailed ? null : status.loggedIn,
      error: status.checkFailed ? (status.error?.message ?? 'ChatGPT account check failed') : null,
    }
  },
  async details(fresh) {
    const runtime = (await import('../codex/codex-runtime')).codexRuntime()
    const [models, limits] = await Promise.all([
      runtime.recentModels().catch(() => null),
      (await import('./codex-admin-driver')).codexAccountDriver.limits(fresh).catch(() => null),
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
    const defaultModel = models?.find((m) => m.isDefault)?.model
    return {
      ...(models ? { models: models.length } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(quotas?.length ? { quotas } : {}),
      network: await network(),
    }
  },
}

export const antigravityCardDriver: EngineAdminDriver = {
  async account(fresh) {
    return (await import('../pty/antigravity-home')).antigravityAccount(fresh)
  },
  // The model list of the shared account (`agy models`), the model agy runs
  // when a chat names none (agy's `/model`, the source chats use too) and the
  // account's quota (agy's `/usage`). A poll never waits for agy: it shows the
  // last read and refreshes a stale one in the background (failures are
  // cached); only an explicit refresh waits for fresh reads.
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
    let models = catalog.lastAntigravityModels()
    if (fresh) {
      const [list] = await Promise.all([
        catalog.loadAntigravityModels(true).catch(() => null),
        signedOut ? null : usage.loadAntigravityUsage(true).catch(() => null),
        signedOut ? null : defaults.loadAntigravityDefaultModel(true).catch(() => null),
      ])
      models = list ?? models
    } else {
      if (!catalog.cachedAntigravityModels()) void catalog.loadAntigravityModels().catch(() => {})
      if (!signedOut && !usage.cachedAntigravityUsage()) void usage.loadAntigravityUsage().catch(() => {})
      // Answers from its cache while fresh; a failure is not retried for 30 s.
      if (!signedOut) void defaults.loadAntigravityDefaultModel().catch(() => {})
    }
    const defaultModel = defaults.antigravityDefaultModel()?.id
    const quota = usage.lastAntigravityUsage()
    // Models as the chat's selector counts them: one per family, its effort
    // variants being levels of it (antigravity-models.ts).
    const families = models
      ? (await import('../pty/antigravity-models')).agyModelEntries(models, undefined).length
      : undefined
    return {
      ...(families !== undefined ? { models: families } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(quota ? { quotas: quota.buckets, quotasAt: quota.at } : {}),
      network: await network(),
    }
  },
}
