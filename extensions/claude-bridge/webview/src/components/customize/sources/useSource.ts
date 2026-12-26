import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceItem, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { neededBy, type SourceFilter } from './source-choice'
import { ownErrors } from '../../../lib/own-errors'

const text = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** The list of a source, what is chosen of it, and the transfer. Without
 *  `given` the folder is read when `load` is called. */
export function useSource(from: SourceInfo, given?: SourceList, before: (item: SourceItem) => boolean = () => false) {
  const bridge = useBridge()
  const source = from.id
  const [filter, setFilter] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')
  const [list, setList] = useState(given)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(given?.items.filter(before).map(({ key }) => key)))
  const [progress, setProgress] = useState<SourceProgress>()
  const [result, setResult] = useState<SourceTransfer>()
  const [refused, setRefused] = useState<{ key: string; error: string }>()
  const [shown, setShown] = useState<{ key: string }>()
  const runs = useRef(0)
  const items = list?.items ?? []
  const needed = useMemo(() => neededBy(items, chosen), [list, chosen])

  useEffect(() => bridge.onSourceProgress((at) => {
    if (at.source === source) setProgress(current => current && at)
  }), [bridge, source])

  const load = useCallback(async () => {
    const run = ++runs.current
    setLoading(true)
    try {
      const next = await ownErrors(bridge).listSource(source)
      if (run !== runs.current) return
      const there = new Set(next.items.map(({ key }) => key))
      setList(next)
      setChosen(current => new Set([...current].filter(key => there.has(key))))
      setError(undefined)
    } catch (failure) {
      if (run === runs.current) setError(text(failure))
    } finally {
      if (run === runs.current) setLoading(false)
    }
  }, [bridge, source])

  /** What of it came; undefined when the transfer did not run at all. */
  async function take(keys: string[]): Promise<SourceTransfer | undefined> {
    setProgress({ source, done: 0, total: keys.length, name: '' })
    setResult(undefined)
    setRefused(undefined)
    try {
      const done = await ownErrors(bridge).takeFromSource(source, keys)
      setResult(done)
      setChosen(current => new Set([...current].filter(key => !keys.includes(key))))
      await load()
      return done
    } catch (failure) {
      setResult({ brought: [], failed: keys.map(key => ({ key, name: items.find(item => item.key === key)?.name ?? key, error: text(failure) })) })
      return undefined
    } finally {
      setProgress(undefined)
    }
  }

  async function leave(key: string): Promise<void> {
    setRefused(undefined)
    try { await ownErrors(bridge).leaveInSource(source, [key]) } catch (failure) {
      return setRefused({ key, error: text(failure) })
    }
    setResult(current => current && { ...current, failed: current.failed.filter(one => one.key !== key) })
    setChosen(current => new Set([...current].filter(one => one !== key)))
    await load()
  }

  function choose(keys: string[], on: boolean): void {
    setChosen((current) => {
      const next = new Set(current)
      for (const key of keys) if (on) next.add(key); else next.delete(key)
      return next
    })
  }

  /** Brings the row of an item into view, whatever is searched for now. */
  function reveal(key: string): void {
    setFilter('all')
    setQuery('')
    setShown({ key })
  }

  const keys = [...new Set([...chosen, ...needed.keys()])]
  return { from, filter, setFilter, query, setQuery, shown, reveal, list, items, error, loading, load, chosen, choose, needed, keys, progress, result, refused, take, leave }
}

export type SourceView = ReturnType<typeof useSource>
