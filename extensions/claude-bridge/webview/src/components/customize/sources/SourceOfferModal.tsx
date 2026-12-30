import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceOffer } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { onePageAsks, useOneAsks } from '../../../lib/one-asks'
import { showToast } from '../../../signals/toasts'
import { hasToken } from '../../../signals/ui'
import { SourceOfferDialog, type SourceQuestion } from './SourceOfferDialog'
import { count } from './source-choice'

/** Asked once for each program, at the first start that finds something in it.
 *  A transfer whose window was closed is told of here when it ends. */
export function SourceOfferModal(): JSX.Element | null {
  const bridge = useBridge()
  const [question, setQuestion] = useState<SourceQuestion>()
  const [working, setWorking] = useState(false)
  const busy = useRef(false)
  const work = (now: boolean) => { busy.current = now; setWorking(now) }
  const answered = useRef(new Set<string>())
  /** Things of one program are on their way: the next one is asked about after them. */
  const bringing = useRef(false)
  const asked = useRef<string | undefined>(undefined)
  asked.current = question?.from.id
  const asks = onePageAsks() && hasToken.value === true

  // A program is read when its turn comes: what came from the one before is in Bridge by then.
  const { known, reread } = useOneAsks(asks, async (latest) => {
    if (!asks || busy.current || bringing.current) return
    const sources = await bridge.getSources().catch((): SourceInfo[] => [])
    let next: SourceQuestion | undefined
    for (const from of sources.filter(({ id }) => !answered.current.has(id))) {
      // One that cannot be read does not hide the others, and is asked about at the next start.
      const { list, fresh, running } = await bridge.getSourceOffer(from.id).catch((): SourceOffer => ({ left: 0 }))
      if (!latest()) return
      if (running) break
      if (list) { next = { from, list, fresh: !!fresh }; break }
    }
    setQuestion(current => current && current.from.id === next?.from.id ? current : next)
  })

  useEffect(() => bridge.onSourceProgress(({ source, result, error }) => {
    bringing.current = !result && !error
    if (bringing.current || asked.current === source) return
    if (onePageAsks()) {
      const failed = result?.failed.length ?? 0
      if (error) showToast({ type: 'error', title: 'Your things were not brought', message: error })
      else if (failed) showToast({ type: 'error', title: `${count(failed, 'item')} not brought`, message: 'Customize → Sources says why.' })
      else showToast({ type: 'success', title: `${count(result!.brought.length, 'item')} brought: they work here now` })
    }
    void reread()
  }), [bridge, reread])

  function close(id: string): void {
    answered.current.add(id)
    setQuestion(undefined)
    work(false)
    void reread()
  }
  if (!question) return null
  return <SourceOfferDialog key={question.from.id} {...question} open={known || working} onWork={work} onClose={() => close(question.from.id)} />
}