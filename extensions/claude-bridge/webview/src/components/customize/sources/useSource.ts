import { useLongWait } from '../../../lib/wait-clock'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceItem, SourceList, SourceProgress, SourceTransfer } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { neededBy, needsChoice, type SourceFilter } from './source-choice'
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
  const currentList = useRef(list)
  currentList.current = list
  const [error, setError] = useState<string>()
  const [reading, setReading] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(given?.items.filter(before).map(({ key }) => key)))
  const [progress, setProgress] = useState<SourceProgress>()
  const showProgress = useLongWait(!!progress)
  const [result, setResult] = useState<SourceTransfer>()
  const [refused, setRefused] = useState<{ key: string; error: string }>()
  const [shown, setShown] = useState<{ key: string }>()
  const runs = useRef(0)
  const submitted = useRef<Record<string, string>>({})
  const items = list?.items ?? []
  const needed = useMemo(() => neededBy(items, chosen), [list, chosen])

  /** Begun here: its answer comes to `take`. */
  const own = useRef<{ operation: string; keys: string[] } | null>(null)

  /** What the list is now; undefined when it could not be read or a later reading took its place. */
  const load = useCallback(async (): Promise<SourceList | undefined> => {
    const run = ++runs.current
    setReading(true)
    try {
      const next = await ownErrors(bridge).listSource(source)
      if (run !== runs.current) return
      // A refresh must not carry a checkmark over a replacement with the same key.
      const there = new Set(next.items.map(({ key }) => key).filter(key =>
        !currentList.current?.revisions || next.revisions?.[key] === currentList.current.revisions[key]))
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

  function finish(result: SourceTransfer): void {
    own.current = null
    setProgress(undefined)
    setResult(result)
    const remove = new Set([...result.brought, ...result.review ?? []])
    setChosen(current => new Set([...current].filter(key => !remove.has(key))))
  }

  // The terminal event can precede the invoke reply. Only one may finish this
  // operation. Another panel's work never becomes this question's receipt.
  useEffect(() => bridge.onSourceProgress(at => {
    if (at.source !== source) return
    const run = own.current
    if (run && at.operation !== run.operation) return
    if (!run && given) return
    if (!at.result && !at.error) return setProgress(at)
    if (at.error) {
      setProgress(undefined)
      if (run) finish({ brought: [], failed: run.keys.map(key => ({ key, name: key, error: at.error! })) })
      else setError(at.error)
    } else if (run) finish(at.result!)
    else {
      setProgress(undefined)
      if (at.result) setResult(at.result)
    }
    if (!given || at.result?.review?.length || at.result?.failed.length) void load()
  }), [bridge, source, load, given])

  async function take(keys: string[], retry = false): Promise<SourceTransfer | undefined> {
    if (own.current || progress || reading) return
    const operation = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const run = own.current = { operation, keys }
    const revisions = retry ? submitted.current : Object.fromEntries(keys.map(key => [key, list?.revisions?.[key] ?? '']))
    submitted.current = revisions
    ++runs.current
    setProgress({ source, operation, done: 0, total: keys.length, name: '' })
    setResult(undefined)
    setRefused(undefined)
    try {
      const done = await ownErrors(bridge).takeFromSource(source, keys, { operation, revisions })
      if (own.current !== run) return
      finish(done)
      await load()
      return done
    } catch (failure) {
      if (own.current !== run) return
      const now = await load()
      if (own.current !== run || now?.running?.operation === operation) return
      const came = new Set(now?.items.filter(({ state }) => state === 'same').map(({ key }) => key))
      const failed = keys.filter(key => !came.has(key))
      finish({
        brought: keys.filter(key => came.has(key)),
        failed: failed.map(key => ({ key, name: items.find(item => item.key === key)?.name ?? key, error: text(failure) })),
      })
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
    if (result?.review?.length) setResult(undefined)
    setFilter('all')
    setQuery('')
    setShown(key === undefined ? undefined : { key })
  }

  const keys = [...new Set([...chosen, ...needed.keys()])]
  const included = new Set(keys)
  const byKey = new Map(items.map(item => [item.key, item]))
  const missing = items.filter(item => included.has(item.key)).flatMap(item => (item.needs ?? []).filter(key => {
    const other = byKey.get(key)
    return !included.has(key) && other?.state !== 'same' && (item.kind === 'hook' || item.kind === 'connector' ||
      item.kind === 'setting' || other && needsChoice(other))
  }))[0]
  return { from, missing, filter, setFilter, query, setQuery, shown, reveal, list, items, error, loading: reading, load, chosen, choose, needed, keys, progress, showProgress, result, refused, take, leave }
}

export type SourceView = ReturnType<typeof useSource>
