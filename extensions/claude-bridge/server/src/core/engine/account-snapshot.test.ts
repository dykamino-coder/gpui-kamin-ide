import { describe, expect, it } from 'vitest'
import { antigravitySnapshot, claudeSnapshot, codexSnapshot } from './account-snapshot'
import { parseUsageScreen } from '../server/utils/plan-usage'
import { agyResetTime } from '../pty/antigravity-usage'
import { parseControlUsage } from '../server/utils/usage-control'
import { normalizeAccountSnapshot } from '@kamin/bridge-contracts/engine-account-snapshot'
import { parseCodexRateLimits } from '../codex/codex-rate-limits'
import { codexPlanUsage } from '../pty/session-codex-usage'

const at = '2026-12-02T21:11:34.000Z'

it('preserves a sole feature window and its scope in the same card/chat conversion', () => {
  const limits = parseCodexRateLimits({
    rateLimits: {
      limitName: 'Code review',
      planType: 'plus',
      secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1900000000 },
    },
  })
  const card = codexSnapshot({}, limits)
  const chat = codexPlanUsage(limits, null, null)
  expect(card.plan).toBe('plus')
  expect(card.windows).toHaveLength(1)
  expect(card.windows[0]).toMatchObject({ scope: 'Code review', label: 'Weekly limit', usedPercent: 12 })
  expect(chat.windows).toEqual([
    expect.objectContaining({
      scope: 'Code review',
      label: 'Weekly limit',
      percent: 12,
      resetsAt: card.windows[0]!.resetsAt,
    }),
  ])
  expect(codexSnapshot({ planType: 'pro' }, limits).plan).toBe('pro')
})

it('retains the sole unassigned app-server window with its own scope and reset in card and chat', () => {
  const limits = parseCodexRateLimits({
    rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 } },
  })
  const card = codexSnapshot({}, limits)
  expect(card.windows).toEqual([
    expect.objectContaining({
      scope: 'Scope not specified',
      usedPercent: 12,
      resetsAt: new Date(1900000000000).toISOString(),
    }),
  ])
  expect(codexPlanUsage(limits, null, null).windows).toEqual([
    expect.objectContaining({
      label: card.windows[0]!.label,
      scope: 'Scope not specified',
      percent: 12,
      resetsAt: card.windows[0]!.resetsAt,
    }),
  ])
})

const providers = {
  claude: () =>
    claudeSnapshot(
      { email: 'test@example.com', plan: 'Max' },
      parseUsageScreen('Current week (all models)\n52% used', at),
    ),
  codex: () =>
    codexSnapshot(
      { email: 'test@example.com', planType: 'plus' },
      parseCodexRateLimits({
        rateLimits: { limitId: 'codex', primary: { usedPercent: 52, windowDurationMins: 10080 } },
      }),
    ),
  antigravity: () =>
    antigravitySnapshot({
      at,
      buckets: [
        {
          id: 'weekly',
          group: 'Gemini models',
          groupModels: [],
          label: 'Weekly',
          description: '',
          window: 'weekly',
          remaining: 0.48,
          resetsAt: null,
        },
      ],
    }),
}

describe.each(Object.entries(providers))('%s account states', (_engine, create) => {
  it.each(['signed-out', 'signed-in-empty', 'signed-in-limits', 'request-error'] as const)(
    '%s preserves the successful provider result or the failure reason',
    (state) => {
      const source = create()
      if (state === 'signed-in-empty') source.windows = []
      if (state === 'request-error') source.errors.push('Usage request failed')
      const snapshot = normalizeAccountSnapshot(source, { loggedIn: state !== 'signed-out', error: null })
      expect(snapshot.state).toBe(state)
      if (state === 'signed-out') {
        expect(snapshot.windows).toEqual([])
        expect(snapshot.errors).toEqual([])
      } else {
        expect(snapshot).toMatchObject(source)
        expect(snapshot.windows.length).toBe(state === 'signed-in-empty' ? 0 : 1)
      }
    },
  )
})

describe('dashboard account snapshots', () => {
  it.each([99, 12])('uses explicit account scope in both card and chat with anonymous %s%%', (anonymous) => {
    const account = { secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1900100000 } }
    const parsed = parseCodexRateLimits({
      rateLimits: anonymous === 12 ? account : { primary: { usedPercent: anonymous, windowDurationMins: 10080 } },
      rateLimitsByLimitId: { codex: account },
    })
    const card = codexSnapshot({}, parsed)
    const chat = codexPlanUsage(parsed, null, null)
    expect(card.windows.map(({ label, scope, usedPercent }) => ({ label, scope, usedPercent }))).toEqual([
      { label: 'Weekly limit', scope: 'All models', usedPercent: 12 },
    ])
    expect(chat.windows.map(({ label, percent }) => ({ label, percent }))).toEqual([
      { label: 'Weekly limit', percent: 12 },
    ])
  })
  it('retains empty successful app-server metadata and feature-specific quota identity', () => {
    const limits = parseCodexRateLimits({
      ordinaryUsageAllowed: false,
      rateLimits: { planType: 'plus', credits: { hasCredits: true, unlimited: false, balance: '4.25' } },
      rateLimitsByLimitId: {
        review: { rateLimitReachedType: 'weekly', primary: { usedPercent: 100, windowDurationMins: 300 } },
      },
    })
    const snapshot = codexSnapshot({}, limits)
    expect(snapshot.plan).toBe('plus')
    expect(snapshot.credits?.balance).toBe('4.25')
    expect(snapshot.windows[0]?.scope).toBe('review')
    expect(snapshot.usageAllowed).toBe(false)
    expect(snapshot.reached).toEqual([{ scope: 'review', reason: 'weekly' }])
    const empty = normalizeAccountSnapshot(codexSnapshot({ planType: 'plus' }, null), { loggedIn: true, error: null })
    expect(empty.state).toBe('signed-in-empty')
    expect(empty.plan).toBe('plus')
    expect(empty.errors).toEqual([])
  })
  it('omits unlabelled feature windows from account limits', () => {
    const snapshot = codexSnapshot(
      {},
      parseCodexRateLimits({
        rateLimits: { secondary: { usedPercent: 35, windowDurationMins: 10080 } },
        rateLimitsByLimitId: { codex: { primary: { usedPercent: 12, windowDurationMins: 300 } } },
      }),
    )
    expect(snapshot.windows.map((w) => ({ id: w.id, used: w.usedPercent }))).toEqual([{ id: 'codex:0', used: 12 }])
  })
  it('reads the stand CLI ISO reset and treats an unstarted epoch window as unknown', () => {
    expect(agyResetTime('2026-12-08T07:19:28Z')).toBe('2026-12-08T07:19:28.000Z')
    expect(agyResetTime('1970-01-01T00:00:00Z')).toBeNull()
    expect(agyResetTime('12/08/2026 07:19:28')).toBe('2026-12-08T07:19:28.000Z')
  })

  it('explains when app-server reports only the weekly window', () => {
    const snapshot = codexSnapshot(
      {},
      {
        buckets: [
          {
            id: 'codex',
            name: null,
            primary: { usedPercent: 44, windowMinutes: 10080, resetsAt: null },
            secondary: null,
            reached: null,
          },
        ],
        credits: null,
        planType: 'prolite',
        usageAllowed: true,
        readAt: Date.parse(at),
      },
    )
    expect(snapshot.windows).toHaveLength(1)
    expect(snapshot.errors).toEqual([])
    expect(snapshot.notReported).toEqual([expect.objectContaining({ label: '5-hour limit', cli: 'ChatGPT CLI' })])
  })
  it('retains every native Claude window and model scope without needing a chat', () => {
    const usage = parseUsageScreen(
      'Current session\n23% used\nResets 6pm (UTC)\nCurrent week (all models)\n52% used\nResets Dec 8 at 6pm (UTC)\nCurrent week (Fable)\n34% used\nResets Dec 8 at 6pm (UTC)',
      at,
    )
    const snapshot = claudeSnapshot({ email: 'test@example.com', plan: 'Max' }, usage)
    expect(snapshot.windows.map((w) => w.usedPercent)).toEqual([23, 52, 34])
    expect(snapshot.windows.map((w) => w.scope)).toEqual(['All models', 'All models', 'Fable'])
    expect(snapshot.windows.map((w) => w.label)).toEqual(['5-hour limit', 'Weekly limit', 'Weekly limit'])
    expect(snapshot.observedAt).toBe(at)
    expect(snapshot.windows[0]?.resetText).toContain('6pm')
  })

  it('retains primary and secondary app-server windows in every bucket', () => {
    const snapshot = codexSnapshot(
      { email: 'test@example.com', planType: 'plus' },
      {
        buckets: [
          {
            id: 'main',
            name: null,
            primary: { usedPercent: 12, windowMinutes: 300, resetsAt: Date.parse(at) },
            secondary: { usedPercent: 35, windowMinutes: 10080, resetsAt: null },
            reached: null,
          },
        ],
        credits: null,
        planType: 'plus',
        usageAllowed: true,
        readAt: Date.parse(at),
      },
    )
    expect(snapshot.windows.map((w) => [w.label, w.usedPercent])).toEqual([
      ['5-hour limit', 12],
      ['Weekly limit', 35],
    ])
    expect(snapshot.observedAt).toBe(at)
  })

  it('converts remaining fractions once and preserves native scope/reset', () => {
    const snapshot = antigravitySnapshot({
      at,
      buckets: [
        {
          id: 'gemini-5h',
          group: 'Gemini Models',
          groupModels: ['Gemini 4 Neon'],
          label: '5 Hour Limit Remaining',
          description: 'Shared usage',
          window: '5h',
          remaining: 0.91,
          resetsAt: at,
        },
      ],
    })
    expect(snapshot.windows[0]).toMatchObject({
      label: '5-hour limit',
      scope: 'Gemini models',
      usedPercent: 9,
      resetsAt: at,
    })
    expect(snapshot.observedAt).toBe(at)
  })

  it('treats a native null window as missing metadata, retaining its technical reason in the title data', () => {
    const snapshot = claudeSnapshot(
      {},
      parseControlUsage(
        {
          rate_limits_available: true,
          rate_limits: { five_hour: null, seven_day: { utilization: 53, resets_at: at } },
        },
        '2.1.328',
      ),
    )
    expect(snapshot.errors).toEqual([])
    expect(snapshot.notReported).toEqual([
      expect.objectContaining({
        label: '5-hour limit',
        cli: 'Claude Code',
        detail: expect.stringContaining('rate_limits.five_hour is null'),
      }),
    ])
  })

  it('shows capture failure while retaining the actual observation time and stale windows', () => {
    const usage = parseUsageScreen('Current session\n23% used', at)
    usage.reason = 'capture-timeout'
    usage.state = 'unavailable'
    usage.windows.forEach((w) => {
      w.freshness = 'stale'
    })
    const snapshot = claudeSnapshot({ error: 'Account request failed' }, usage)
    expect(snapshot.errors.join(' ')).toContain('capture-timeout')
    expect(snapshot.errors.join(' ')).toContain('Account request failed')
    expect(snapshot.windows[0]?.stale).toBe(true)
    expect(snapshot.observedAt).toBe(at)
  })
})
