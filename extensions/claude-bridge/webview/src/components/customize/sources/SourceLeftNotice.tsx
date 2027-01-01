import { useLongWait } from '../../../lib/wait-clock'
import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { SourceInfo, SourceProgress } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { useShownRead } from '../../../lib/page-shown'
import { showToast } from '../../../signals/toasts'
import { Button } from '../../ui/Button'
import { SourceOfferDialog, type SourceQuestion } from './SourceOfferDialog'
import { TransferProgress } from './SourceTransferBar'
import { count, countNew } from './source-choice'
import styles from './Sources.module.css'
import { errorText, ownErrors } from '../../../lib/own-errors'

/** What a person put off in one program: it is still only there. */
function LeftIn({ from }: { from: SourceInfo }): JSX.Element | null {
  const bridge = useBridge()
  const [left, setLeft] = useState(0)
  const [fresh, setFresh] = useState(false)
  const [question, setQuestion] = useState<SourceQuestion>()

  const [running, setRunning] = useState<SourceProgress>()

  const visible = useLongWait(!!running)
  useEffect(() => {
    let run = 0
    const read = async (): Promise<void> => {
      const turn = ++run
      try {
        const offer = await bridge.getSourceOffer(from.id)
        if (turn !== run) return
        // That number is of the day the choice was put off. Until it is counted
        // again the one on the screen is the better of the two.
        setLeft(shown => offer.left && shown ? shown : offer.left)
        setFresh(!!offer.fresh)
        setRunning(offer.running)
        if (!offer.left || offer.running) return
        const { items } = await bridge.listSource(from.id)
        if (turn === run) setLeft(countNew(items))
      } catch { /* nothing to say */ }
    }
    const back = () => void read()
    back()
    // The folder is another program's: the person was there, and comes back.
    window.addEventListener('focus', back)
    const unheard = bridge.onSourceProgress((at) => {
      if (at.source !== from.id) return
      if (at.result || at.error) { setRunning(undefined); void read() }
      else setRunning(at)
    })
    return () => { run = -1; window.removeEventListener('focus', back); unheard() }
  }, [bridge, from])

  async function choose(): Promise<void> {
    try {
      const list = await ownErrors(bridge).listSource(from.id)
      setLeft(countNew(list.items))
      setQuestion({ from, fresh, list })
    } catch (error) {
      showToast({ type: 'error', title: from.name, message: errorText(error) })
    }
  }

  if (!left && !running && visible && !question) return null
  return (
    <>
      {running && !question && <div class={`${styles.note} ${styles.left}`}><TransferProgress at={running} /></div>}
      {left > 0 && !visible && <div class={`${styles.note} ${styles.left}`} role="status">
        <i class="fas fa-download" aria-hidden="true" />
        <span class={styles.outcome}>{count(left, 'item')} from {from.name} {left === 1 ? 'is' : 'are'} not in KBridge and {left === 1 ? 'does' : 'do'} not work here.</span>
        <Button disabled={!!running} onClick={() => void choose()}>Choose items…</Button>
      </div>}
      {question && <SourceOfferDialog {...question} choosing onClose={(rest) => { setQuestion(undefined); setLeft(rest) }} />}
    </>
  )
}

/** In Settings, while a choice is put off. */
export function SourceLeftNotice(): JSX.Element {
  const bridge = useBridge()
  const [found, setFound] = useState<SourceInfo[]>([])

  useShownRead(() => bridge.getSources().then(setFound, () => { /* nothing to say */ }), [bridge])

  return <>{found.map(from => <LeftIn key={from.id} from={from} />)}</>
}
