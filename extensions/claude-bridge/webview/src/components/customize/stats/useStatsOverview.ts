import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { readPanelCache, writePanelCache } from '../../../lib/panel-cache'
import { serverFetch } from '../../../lib/server-fetch'
import type { DailySessions, HourlyBucket } from '../../../utils/stats-local'
import { ownErrors } from '../../../lib/own-errors'

export type Range = 'all' | '30d' | '7d'

export interface ModelTotal { name: string; in: number; out: number; pct: number }

export interface Overview {
  range: Range
  sessions: number
  userMessages: number
  assistantMessages: number
  totalTokens: number
  favoriteModel: string | null
  models?: ModelTotal[]
  hourly: HourlyBucket[]
  /** compact `agg=hm` mode: exact per-local-day distinct session counts. */
  dailySessions?: DailySessions[]
}

/** The usage of this token on its server, for one range. */
export function useStatsOverview(range: Range) {
  const bridge = useBridge()
  const [data, setData] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Retry: bumping the counter re-runs the fetch effect.
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    setError(null)
    // Cache-first: paint the last-known overview for this range instantly
    // (heatmap + metrics), then revalidate against the server in the
    // background. A cold open no longer blanks to "Loading…" every time.
    const cacheKey = `stats.overview.v1.${range}`
    const cached = readPanelCache<Overview>(cacheKey)
    if (cached) { setData(cached); setLoading(false) } else { setData(null); setLoading(true) }
    ;(async () => {
      try {
        const cfg = await ownErrors(bridge).getConfig()
        if (!cfg?.serverUrl) { if (!cached) setError('No server configured'); setLoading(false); return }
        const httpUrl = cfg.serverUrl.replace(/^ws/, 'http').replace(/\/ws\/session$/, '')
        const headers: Record<string, string> = {}
        if (cfg.token) headers['Authorization'] = `Bearer ${cfg.token}`
        // Compact aggregation (`agg=hm`) keeps the payload small on busy
        // multi-user servers; tz = getTimezoneOffset so the server buckets
        // the per-day session counts by OUR local day.
        const res = await serverFetch(ownErrors(bridge), httpUrl, `/api/dashboard/stats/overview?range=${range}&agg=hm&tz=${new Date().getTimezoneOffset()}`, { headers })
        if (!res.ok) { if (!cached) setError(res.error || `Server returned ${res.status}`); setLoading(false); return }
        const payload = res.data as Overview
        if (!cancelled) { setData(payload); writePanelCache(cacheKey, payload); setLoading(false) }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e))
          setLoading(false)
        }
      }
    })()
    return () => { cancelled = true }
  }, [range, reload])

  return { data, loading, error, retry: () => { setReload((n) => n + 1) } }
}
