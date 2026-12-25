import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { SourceInfo } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { onPageShown } from '../../../lib/page-shown'
import { showToast } from '../../../signals/toasts'
import { Button } from '../../ui/Button'
import { SourceOfferDialog, type SourceQuestion } from './SourceOfferModal'
import { count } from './source-choice'
import styles from './Sources.module.css'

/** What a person put off in one program: it is still only there. */
function LeftIn({ from }: { from: SourceInfo }): JSX.Element | null {
  const bridge = useBridge()
  const [left, setLeft] = useState(0)
  const [fresh, setFresh] = useState(false)
  const [question, setQuestion] = useState<SourceQuestion>()

  useEffect(() => {
    void bridge.getSourceOffer(from.id).then((offer) => { setLeft(offer.left); setFresh(!!offer.fresh) }, () => { /* nothing to say */ })
  }, [bridge, from])

  async function choose(): Promise<void> {
    try { setQuestion({ from, fresh, list: await bridge.listSource(from.id) }) } catch (error) {
      showToast({ type: 'error', title: from.name, message: error instanceof Error ? error.message : String(error) })
    }
  }

  if (!left) return null
  return (
    <>
      <div class={`${styles.warning} ${styles.left}`} role="status">
        <i class="fas fa-download" aria-hidden="true" />
        <span class={styles.outcome}>{count(left, 'item')} from {from.name} {left === 1 ? 'is' : 'are'} not in Bridge and {left === 1 ? 'does' : 'do'} not work here.</span>
        <Button onClick={() => void choose()}>Choose…</Button>
      </div>
      {question && <SourceOfferDialog {...question} onClose={(rest) => { setQuestion(undefined); setLeft(rest) }} />}
    </>
  )
}

/** In Settings, while a choice is put off. */
export function SourceLeftNotice(): JSX.Element {
  const bridge = useBridge()
  const [found, setFound] = useState<SourceInfo[]>([])

  useEffect(() => {
    const read = () => { void bridge.getSources().then(setFound, () => { /* nothing to say */ }) }
    if (!document.hidden) read()
    return onPageShown(read)
  }, [bridge])

  return <>{found.map(from => <LeftIn key={from.id} from={from} />)}</>
}
