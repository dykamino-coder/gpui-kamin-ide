import { useLongWait } from '../../../lib/wait-clock'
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
  const [reading, setReading] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(given?.items.filter(before).map(({ key }) => key)))
  const [progress, setProgress] = useState<SourceProgress>()
  const showProgress = useLongWait(!!progress)
  const [result, setResult] = useState<SourceTransfer>()
  const [refused, setRefused] = useState<{ key: string; error: string }>()
  const [shown, setShown] = useState<{ key: string }>()
  const runs = useRef(0)
  const items = list?.items ?? []
  const needed = useMemo(() => neededBy(items, chosen), [list, chosen])

  /** Begun here: its answer comes to `take`. */
  const own = useRef(false)

  /** What the list is now; undefined when it could not be read or a later reading took its place. */
  const load = useCallback(async (): Promise<SourceList | undefined> => {
    const run = ++runs.current
    setReading(true)
    try {
      const next = await ownErrors(bridge).listSource(source)
      if (run !== runs.current) return
      const there = new Set(next.items.map(({ key }) => key))
      setList(next)
      setProgress(next.running)
      setChosen(current => new Set([...current].filter(key => there.has(key))))
      setError(undefined)
      return next
    } catch (failure) {
      if (run === runs.current) setError(text(failure))
    } finally {
      if (run === runs.current) setReading(false)
    }
  }, [bridge, source])

  // One transfer for the whole program: begun in another window, it is shown here all the same.
  useEffect(() => bridge.onSourceProgress((at) => {
    if (at.source !== source) return
    if (!at.result && !at.error) return setProgress(at)
    if (own.current && !at.result) return
    setProgress(undefined)
    if (at.error) return setError(at.error)
    const { brought } = at.result!
    setResult(at.result)
    setChosen(current => new Set([...current].filter(key => !brought.includes(key))))
    if (!own.current) void load()
  }), [bridge, source, load])

  /** What of it came; undefined when no answer tells it. */
  async function take(keys: string[]): Promise<SourceTransfer | undefined> {
    if (own.current || progress || reading) return
    own.current = true
    setProgress({ source, done: 0, total: keys.length, name: '' })
    setResult(undefined)
    setRefused(undefined)
    try {
      const done = await ownErrors(bridge).takeFromSource(source, keys)
      setResult(done)
      setChosen(current => new Set([...current].filter(key => !keys.includes(key))))
      setProgress(undefined)
      await load()
      return done
    } catch (failure) {
      // The answer was lost, not the transfer: it goes on without this page, and the folder tells what came.
      own.current = false
      const now = await load()
      if (now?.running) return undefined
      setProgress(undefined)
      const came = new Set(now?.items.filter(({ state }) => state === 'same').map(({ key }) => key))
      const failed = keys.filter(key => !came.has(key))
      setResult({
        brought: keys.filter(key => came.has(key)),
        failed: failed.map(key => ({ key, name: items.find(item => item.key === key)?.name ?? key, error: text(failure) })),
      })
      return undefined
    } finally {
      own.current = false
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

  /** Brings the row of an item into view, whatever is searched for now; without one, the list from its start. */
  function reveal(key?: string): void {
    setFilter('all')
    setQuery('')
    setShown(key === undefined ? undefined : { key })
  }

  const keys = [...new Set([...chosen, ...needed.keys()])]
  return { from, filter, setFilter, query, setQuery, shown, reveal, list, items, error, loading: reading, load, chosen, choose, needed, keys, progress, showProgress, result, refused, take, leave }
}

export type SourceView = ReturnType<typeof useSource>
