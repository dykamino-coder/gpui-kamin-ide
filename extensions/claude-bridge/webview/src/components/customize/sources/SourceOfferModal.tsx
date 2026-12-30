import modal from '@kamin/bridge-ui/Modal.module.css'
import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceList, SourceOffer } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { useDialogFocus } from '../../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../../lib/escape-router'
import { onePageAsks, useOneAsks } from '../../../lib/one-asks'
import { hasToken } from '../../../signals/ui'
import { Button } from '../../ui/Button'
import { SourcePicker } from './SourcePicker'
import { SourceTransferBar } from './SourceTransferBar'
import { idleHooks, wasInUse } from './source-choice'
import { useSource } from './useSource'
import styles from './Sources.module.css'

const SHOWN_HOOKS = 5

/** What there is to choose from in one program. */
export interface SourceQuestion {
  from: SourceInfo
  list: SourceList
  /** No earlier use of Bridge is known, so nothing is told as lost. */
  fresh: boolean
}

/** The question itself. `onClose(left)`: how many things were put off.
 *  `open`: it stands here now; closed, it keeps what is selected. `onWork`: its
 *  transfer runs or has just ended, and is seen to the end where it was begun. */
export function SourceOfferDialog({ from, list, fresh, open = true, onWork, onClose }: SourceQuestion & {
  open?: boolean
  onWork?: (working: boolean) => void
  onClose: (left: number) => void
}): JSX.Element | null {
  const bridge = useBridge()
  const view = useSource(from, list, wasInUse)
  const dialog = useRef<HTMLDivElement>(null)
  const idle = idleHooks(view.items)
  const decided = !!view.result?.brought.length
  const working = !!view.progress || !!view.result
  useEffect(() => { onWork?.(working) }, [working])
  useDialogFocus(open, dialog)
  useEscapeLayer(open, escapePriority.dialog, () => { void close() }, () => dialog.current)

  async function close(): Promise<void> {
    if (view.progress) return
    if (decided) return onClose(0)
    onClose(view.items.filter(({ state }) => state === 'new').length)
    try { await bridge.putOffSource(from.id) } catch { /* it is asked again at the next start */ }
  }

  if (!open) return null
  return (
    <div class={modal.overlay}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="source-offer-title" tabIndex={-1} class={modal.modal} style="width:640px">
        <div class={styles.top}>
          <h2 id="source-offer-title">Bring your things from {from.name}</h2>
          <p>
            {fresh
              ? `Bridge can work with your plugins, hooks and skills from ${from.name}. It copies them to ~/.kbridge, ${from.folder} stays as it is. What is turned on in ${from.name} is selected.`
              : `Bridge now works with its own copies in ~/.kbridge and no longer with those in ${from.folder}, which stay as they are. What it used until now is selected.`}
            {' '}You can also choose later in Customize → Sources.
          </p>
          {idle.length > 0 && (
            <div class={fresh ? styles.note : styles.warning} role="note">
              <i class={`fas ${fresh ? 'fa-circle-info' : 'fa-triangle-exclamation'}`} aria-hidden="true" />
              <div class={styles.outcome}>
                <div><b>{fresh ? 'These hooks run in Bridge only after you bring them:' : 'These hooks do not run until you bring them:'}</b></div>
                {idle.slice(0, SHOWN_HOOKS).map((hook, index) => <div key={index} class={styles.hook} title={hook}>{hook}</div>)}
                {idle.length > SHOWN_HOOKS && <div>and {idle.length - SHOWN_HOOKS} more</div>}
              </div>
            </div>
          )}
        </div>
        <SourcePicker view={view} />
        <SourceTransferBar view={view} onBring={() => void view.take(view.keys)} onDone={() => void close()}>
          <Button variant="ghost" onClick={() => void close()}>{decided ? 'Close' : 'Not now'}</Button>
        </SourceTransferBar>
      </div>
    </div>
  )
}

/** Asked once for each program, at the first start that finds something in it. */
export function SourceOfferModal(): JSX.Element | null {
  const bridge = useBridge()
  const [question, setQuestion] = useState<SourceQuestion>()
  const [working, setWorking] = useState(false)
  const busy = useRef(false)
  const work = (now: boolean) => { busy.current = now; setWorking(now) }
  const answered = useRef(new Set<string>())
  const asks = onePageAsks() && hasToken.value === true

  // A program is read when its turn comes: what came from the one before is in Bridge by then.
  const { known, reread } = useOneAsks(asks, async (latest) => {
    if (!asks || busy.current) return
    const sources = await bridge.getSources().catch((): SourceInfo[] => [])
    let next: SourceQuestion | undefined
    for (const from of sources.filter(({ id }) => !answered.current.has(id))) {
      // One that cannot be read does not hide the others, and is asked about at the next start.
      const { list, fresh } = await bridge.getSourceOffer(from.id).catch((): SourceOffer => ({ left: 0 }))
      if (!latest()) return
      if (list) { next = { from, list, fresh: !!fresh }; break }
    }
    setQuestion(current => current && current.from.id === next?.from.id ? current : next)
  })

  function close(id: string): void {
    answered.current.add(id)
    setQuestion(undefined)
    work(false)
    void reread()
  }
  if (!question) return null
  return <SourceOfferDialog key={question.from.id} {...question} open={known || working} onWork={work} onClose={() => close(question.from.id)} />
}
