import { describe, expect, it } from 'vitest'
import { antigravitySnapshot, claudeSnapshot, codexSnapshot } from './account-snapshot'
import { parseUsageScreen } from '../server/utils/plan-usage'
import { agyResetTime } from '../pty/antigravity-usage'

const at = '2026-12-02T21:11:34.000Z'

describe('dashboard account snapshots', () => {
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
    expect(snapshot.errors).toContain('App-server did not report a 5-hour window')
  })
  it('retains every native Claude window and model scope without needing a chat', () => {
    const usage = parseUsageScreen(
      'Current session\n23% used\nResets 6pm (UTC)\nCurrent week (all models)\n52% used\nResets Dec 8 at 6pm (UTC)\nCurrent week (Fable)\n34% used\nResets Dec 8 at 6pm (UTC)',
      at,
    )
    const snapshot = claudeSnapshot({ email: 'test@example.com', plan: 'Max' }, usage)
    expect(snapshot.windows.map((w) => w.usedPercent)).toEqual([23, 52, 34])
    expect(snapshot.windows.map((w) => w.scope)).toEqual(['All models', 'All models', 'Fable'])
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
      scope: 'Gemini Models',
      usedPercent: 9,
      resetsAt: at,
    })
    expect(snapshot.observedAt).toBe(at)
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
