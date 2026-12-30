import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceOffer, SourceProgress } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { useLongWait } from '../../../lib/wait-clock'
import { onePageAsks, useOneAsks } from '../../../lib/one-asks'
import { showToast } from '../../../signals/toasts'
import { TransferProgress } from './SourceTransferBar'
import styles from './Sources.module.css'
import { hasToken, onePage } from '../../../signals/ui'
import { SourceOfferDialog, type SourceQuestion } from './SourceOfferDialog'
import { count } from './source-choice'

// Keep brief transfers out of Zen. Changes to the count do not restart
// the delay or request a frame when nothing is happening.
function ZenTransfer({ at }: { at: SourceProgress }): JSX.Element | null {
  return useLongWait(true) ? <div class={styles.zen}><TransferProgress at={at} /></div> : null
}

/** Asked once for each program, at the first start that finds something in it.
 *  A transfer whose window was closed is told of here when it ends. */
export function SourceOfferModal(): JSX.Element | null {
  const bridge = useBridge()
  const [question, setQuestion] = useState<SourceQuestion>()
  const [running, setRunning] = useState<SourceProgress>()
  const [working, setWorking] = useState(false)
  const busy = useRef(false)
  const work = (now: boolean) => { busy.current = now; setWorking(now) }
  const answered = useRef(new Set<string>())
  /** Things of one program are on their way: the next one is asked about after them. */
  const bringing = useRef<SourceProgress['source'] | undefined>(undefined)
  const asked = useRef<string | undefined>(undefined)
  asked.current = question?.from.id
  const asks = onePageAsks() && hasToken.value === true

  // A program is read when its turn comes: what came from the one before is in Bridge by then.
  const { known, reread } = useOneAsks(asks, async (latest) => {
    if (!asks || busy.current) return
    // A page may have slept through the final event. Check the previous
    // transfer even if the person already dismissed its window.
    if (bringing.current) {
      const at = await bridge.getSourceOffer(bringing.current).catch(() => undefined)
      if (!latest() || !at) return
      bringing.current = at.running?.source
      setRunning(at.running)
      if (at.running) return
    }
    const sources = await bridge.getSources().catch((): SourceInfo[] => [])
    if (!latest()) return
    let next: SourceQuestion | undefined
    for (const from of sources.filter(({ id }) => !answered.current.has(id))) {
      // One that cannot be read does not hide the others, and is asked about at the next start.
      const { list, fresh, running } = await bridge.getSourceOffer(from.id).catch((): SourceOffer => ({ left: 0 }))
      if (!latest()) return
      if (running) { setRunning(running); bringing.current = running.source; break }
      if (list) { next = { from, list, fresh: !!fresh }; break }
    }
    setQuestion(current => current && current.from.id === next?.from.id ? current : next)
  })

  useEffect(() => bridge.onSourceProgress(at => {
    const { source, result, error } = at
    bringing.current = result || error ? undefined : source
    if (!bringing.current || onePage.peek()?.front) setRunning(bringing.current ? at : undefined)
    if (bringing.current || asked.current === source) return
    if (onePageAsks()) {
      const failed = result?.failed.length ?? 0
      if (error) showToast({ type: 'error', title: 'KBridge couldn’t confirm what was copied', message: error })
      else if (result?.failed.some(item => item.partial)) showToast({ type: 'error', title: 'Some items were only partly brought',
        message: 'Check what was saved in Customize → Sources.' })
      else if (result?.warning) showToast({ type: 'error', title: `${count(result.brought.length, 'item')} brought`, message: result.warning })
      else if (failed) showToast({ type: 'error', title: `${count(failed, 'item')} not brought`, message: 'Customize → Sources says why.' })
      else showToast({ type: 'success', title: `${count(result!.brought.length, 'item')} brought: they work here now` })
    }
    void reread()
  }), [bridge, reread])

  function close(id: string): void {
    answered.current.add(id)
    setQuestion(undefined)
    work(false)
    if (!bringing.current) void reread()
  }
  // Zen has no status bar. Only the chosen chat carries a transfer after
  // its dialog has gone, including one begun before that chat was mounted.
  if (!question) return running && asks && onePage.value?.front
    ? <ZenTransfer key={running.source} at={running} /> : null
  return <SourceOfferDialog key={question.from.id} {...question} open={known || working} onWork={work} onClose={() => close(question.from.id)} />
}
