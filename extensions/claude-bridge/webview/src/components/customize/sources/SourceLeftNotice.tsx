import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { SourceList } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { onPageShown } from '../../../lib/page-shown'
import { showToast } from '../../../signals/toasts'
import { Button } from '../../ui/Button'
import { SourceOfferDialog } from './SourceOfferModal'
import { count } from './source-choice'
import styles from './Sources.module.css'

/** In Settings, while the choice is put off: what is still in Claude Code only. */
export function SourceLeftNotice(): JSX.Element | null {
  const bridge = useBridge()
  const [left, setLeft] = useState(0)
  const [list, setList] = useState<SourceList>()

  useEffect(() => {
    const read = () => { void bridge.getSourceOffer('claude').then(offer => setLeft(offer.left), () => { /* nothing to say */ }) }
    if (!document.hidden) read()
    return onPageShown(read)
  }, [bridge])

  async function choose(): Promise<void> {
    try { setList(await bridge.listSource('claude')) } catch (error) {
      showToast({ type: 'error', title: 'Claude Code', message: error instanceof Error ? error.message : String(error) })
    }
  }

  if (!left) return null
  return (
    <>
      <div class={`${styles.warning} ${styles.left}`} role="status">
        <i class="fas fa-download" aria-hidden="true" />
        <span class={styles.outcome}>{count(left, 'item')} from Claude Code {left === 1 ? 'is' : 'are'} not in Bridge and {left === 1 ? 'does' : 'do'} not work here.</span>
        <Button onClick={() => void choose()}>Choose…</Button>
      </div>
      {list && <SourceOfferDialog list={list} onClose={(rest) => { setList(undefined); setLeft(rest) }} />}
    </>
  )
}
