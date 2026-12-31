import { useSignal } from '@preact/signals'
import { useLongWait } from '../../../lib/wait-clock'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceItem, SourceList, SourceProgress, SourceSelection } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { canBring, neededBy, needsChoice, type SourceFilter } from './source-choice'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { canRead, onPageShown } from '../../../lib/page-shown'

type Transfer = SourceProgress & { selection?: SourceSelection; lost?: string }
const ended = (at: SourceProgress) => !!(at.result || at.error)

/** The list of a source, what is chosen of it, and the transfer. Without
 *  `given` the folder is read when `load` is called. */
export function useSource(from: SourceInfo, given?: SourceList, before: (item: SourceItem) => boolean = () => false) {
  const bridge = useBridge()
  const source = from.id
  const [filter, setFilter] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')
  const folder = useSignal(given)
  const list = folder.value
  const [error, setError] = useState<string>()
  const [reading, setReading] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(given?.items.filter(before).map(({ key }) => key)))
  // The page that started an operation alone owns the reviewed revisions.
  const transfer = useSignal<Transfer>()
  const { result, error: reported, selection, lost } = transfer.value ?? {}
  const uncertain = reported || (error ? lost : undefined)
  const progress = result || uncertain ? undefined : transfer.value
  const showProgress = useLongWait(!!progress)
  const [refused, setRefused] = useState<{ key: string; error: string }>()
  const [shown, setShown] = useState<{ key: string }>()
  const runs = useRef(0)
  const items = list?.items ?? []
  const needed = useMemo(() => neededBy(items, chosen), [list, chosen])

  // Event, reply and recovery all finish through this gate. A duplicate
  // cannot refresh twice or change the selection of a subsequent attempt.
  const receive = useCallback((at: SourceProgress) => {
    const current = transfer.peek()
    if (at.source !== source) return false
    if (current && current.operation === at.operation) {
      if (ended(current)) return false
      transfer.value = { ...at, selection: current.selection, lost: ended(at) ? undefined : current.lost }
    } else {
      if (given || current && !ended(current)) return false
      transfer.value = at
    }
    if (!ended(at)) return false
    if (at.result) choose([...at.result.brought, ...at.result.review ?? []], false)
    return true
  }, [source, given])

  const load = useCallback(async () => {
    const run = ++runs.current
    setReading(true)
    try {
      const next = await ownErrors(bridge).listSource(source)
      if (run !== runs.current) return
      const previous = folder.peek()?.revisions
      const there = new Set(next.items.filter(canBring).map(item => item.key))
      folder.value = next
      setChosen(current => new Set([...current].filter(key => there.has(key) && (!previous || next.revisions?.[key] === previous[key]))))
      setError(undefined)
      const active = transfer.peek()
      if (active && !ended(active)) {
        const id = active.operation
        if (id && next.receipt?.operation === id) receive(next.receipt)
        else if ((!next.running || next.running.operation !== id) && (active.lost || !active.selection)) {
          receive({ ...active, error: active.lost || 'The transfer ended while this page was away.' })
        }
      }
      if (next.running) receive(next.running)
    } catch (failure) {
      if (run === runs.current) setError(errorText(failure))
    } finally {
      if (run === runs.current) setReading(false)
    }
  }, [bridge, source, receive])

  useEffect(() => bridge.onSourceProgress(at => {
    if (receive(at)) void load()
  }), [bridge, receive, load])

  // A missed event after an invoke timeout must not strand an open picker.
  useEffect(() => {
    if (!lost || !progress || reading) return
    const timer = setTimeout(() => { if (canRead()) void load() }, 5000)
    return () => clearTimeout(timer)
  }, [lost, progress, reading, load])
  useEffect(() => given && lost ? onPageShown(() => void load()) : undefined, [given, lost, load])

  async function take(keys: string[], retry = false): Promise<void> {
    const current = transfer.peek()
    if (reading || error || (current && !ended(current))) return
    const revisions = retry ? current?.selection?.revisions : Object.fromEntries(keys.map(key => [key, list?.revisions?.[key] ?? '']))
    if (!revisions) return
    const operation = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const selection = { operation, revisions }
    const at = { source, operation, done: 0, total: keys.length, name: '' }
    transfer.value = { ...at, selection }
    setRefused(undefined)
    try {
      const result = await ownErrors(bridge).takeFromSource(source, keys, selection)
      if (transfer.peek()?.selection === selection && receive({ ...at, result })) await load()
    } catch (failure) {
      const pending = transfer.peek()
      if (pending?.selection !== selection || ended(pending)) return
      transfer.value = { ...pending, lost: errorText(failure) }
      await load()
    }
  }

  async function leave(key: string): Promise<void> {
    setRefused(undefined)
    try { await ownErrors(bridge).leaveInSource(source, [key]) } catch (failure) {
      return setRefused({ key, error: errorText(failure) })
    }
    const current = transfer.peek()
    if (result && current?.result === result) {
      transfer.value = { ...current, result: { ...result, failed: result.failed.filter(one => one.key !== key) } }
    }
    choose([key], false)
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
    if (result?.review?.length || uncertain || !selection) transfer.value = undefined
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
  return { from, missing, filter, setFilter, query, setQuery, shown, reveal, list, items, error, loading: reading, load, chosen, choose, needed, keys, progress, showProgress, result, uncertain, canRetry: !!selection, refused, take, leave }
}

export type SourceView = ReturnType<typeof useSource>
