import modal from '@kamin/bridge-ui/Modal.module.css'
import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { SourceInfo, SourceList } from '@kamin/bridge-contracts/extension-source'
import { programDialog, tellDialog, useProgramQuestion } from '../../../lib/program-question'
import { useBridge } from '../../../hooks/useBridge'
import { useDialogFocus } from '../../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../../lib/escape-router'
import { Button } from '../../ui/Button'
import { SourcePicker } from './SourcePicker'
import { SourceSummary } from './SourceSummary'
import { Outcome, SourceTransferBar } from './SourceTransferBar'
import { QuestionHeader, useQuestionSize } from '../Question'
import q from '../Question.module.css'
import { count, needsChoice, wasInUse } from './source-choice'
import { useSource } from './useSource'
import styles from './SourceOffer.module.css'

/** What there is to choose from in one program. */
export interface SourceQuestion {
  from: SourceInfo
  list: SourceList
  /** No earlier use of Bridge is known, so nothing is told as lost. */
  fresh: boolean
}

/** The question: what is offered, what follows from each answer, and one press for
 *  all of it. The things themselves, to choose from and to read, are one step behind.
 *  `onClose(left)`: how many things were put off. `open`: it stands here now; closed,
 *  it keeps what is selected. `onWork`: its transfer runs or has just ended, and is
 *  seen to the end where it was begun. `choosing`: it was opened to choose. */
interface Props extends SourceQuestion {
  open?: boolean
  choosing?: boolean
  onWork?: (working: boolean) => void
  onClose: (left: number) => void
}

/** Only the page presenting the list subscribes to its changes and reloads it. */
export function SourceOfferDialog(props: Props): JSX.Element | null {
  const { from, choosing, onClose, list } = props
  const remote = useProgramQuestion({ kind: 'source', id: from.id, requested: !!choosing }, props.open !== false,
    reply => onClose(reply.left ?? list.items.filter(item => item.state === 'new').length))
  return remote ? null : <Offer {...props} />
}

function Offer({ from, list, fresh, open = true, choosing = false, onWork, onClose }: Props): JSX.Element | null {
  const bridge = useBridge()
  const view = useSource(from, list, item => wasInUse(item) && !needsChoice(item))
  const dialog = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const told = useRef<HTMLDivElement>(null)
  // What was offered stays on the plate while it comes and after.
  const selected = () => view.items.filter(({ key }) => view.chosen.has(key) || view.needed.has(key))
  const [offered, setOffered] = useState(selected)
  const [picking, setPicking] = useState(choosing || !list.items.some(wasInUse))
  const review = view.items.filter(item => wasInUse(item) && needsChoice(item) && !view.chosen.has(item.key))
  const { result, progress } = view
  const partial = result?.failed.some(item => item.partial)
  const decided = !!result?.brought.length || partial
  const working = !!progress || !!result || !!view.uncertain
  useEffect(() => {
    onWork?.(working)
    if (programDialog) tellDialog('working', { busy: working })
  }, [working])
  // In a small window scroll to a failure, otherwise to the current step.
  useEffect(() => {
    if (view.showProgress || result) (result?.failed.length ? told : head).current?.scrollIntoView({ block: 'nearest' })
  }, [view.showProgress, result])
  useQuestionSize(dialog, open, picking ? 'list' : 'summary')
  useDialogFocus(open, dialog)
  const back = picking && !choosing && list.items.some(wasInUse) && !working
  useEscapeLayer(open, escapePriority.dialog, () => { if (back) leave(); else void close() }, () => dialog.current)

  function leave(): void {
    setOffered(selected())
    setPicking(false)
    dialog.current?.focus()
  }

  function choose(key?: string): void {
    view.reveal(key)
    setPicking(true)
  }

  async function close(): Promise<void> {
    if (progress || decided) return onClose(0)
    const left = view.items.filter(({ state }) => state === 'new').length
    if (programDialog) return tellDialog('later', { left })
    void bridge.putOffSource(from.id).catch(() => {})
    onClose(left)
  }

  if (!open) return null
  const replaces = offered.some(({ state }) => state === 'kept' || state === 'both' || state === 'changed')
  const skipped = list.items.filter(item => !view.chosen.has(item.key) && !view.needed.has(item.key))
  const off = skipped.some(({ state, off }) => state === 'new' && off)
  const differ = skipped.filter(({ state }) => state === 'changed' || state === 'both' || state === 'kept').length
  const came = result?.brought.length ?? 0
  const lost = result?.failed.length ?? 0
  const signedOut = result && offered.some(item => item.signInAgain && result.brought.includes(item.key))
  const title = view.showProgress ? `Bringing your setup from ${from.name}`
    : view.uncertain || partial ? `Review your import from ${from.name}`
    : lost ? `${count(lost, 'item')} from ${from.name} ${lost === 1 ? 'was' : 'were'} not brought`
      : result ? `Your setup from ${from.name} is here` : `Bring your setup from ${from.name}?`
  const notNow = <Button disabled={!!progress} onClick={() => void close()}>{decided ? 'Close' : 'Not now'}</Button>
  return (
    <div class={modal.overlay} onClick={event => { if (event.target === event.currentTarget) void close() }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="source-offer-title" tabIndex={-1}
        class={[modal.modal, q.sheet, picking && styles.picking].filter(Boolean).join(' ')}>
        {picking
          ? (
            <>
              <header class={styles.pickHead}>
                {back && <Button size="icon" variant="ghost" icon="fa-arrow-left" aria-label="Back" data-tooltip="Back" onClick={leave} />}
                <div>
                  <h2 id="source-offer-title">Choose what to bring from {from.name}</h2>
                  <p>KBridge copies your selection to ~/.kbridge. Your originals stay in {from.folder}.</p>
                </div>
              </header>
              <SourcePicker view={view} />
              <SourceTransferBar view={view} onBring={() => void view.take(view.keys)} onDone={() => void close()} onLeave={() => void close()}>{notNow}</SourceTransferBar>
            </>
          )
          : (
            <>
              <div class={q.body}>
                <div ref={head} class={styles.summary}>
                  <QuestionHeader id="source-offer-title" title={title}
                    icon={lost || view.uncertain ? 'fa-triangle-exclamation' : result ? 'fa-check' : 'fa-download'}>
                    {view.showProgress ? 'You can close this window and keep working.'
                      : view.uncertain ? 'Check which items are already in KBridge before trying again.'
                      : result ? came ? `${count(came, 'item')} ${came === 1 ? 'was' : 'were'} copied to KBridge.` : 'Check the items below before trying again.'
                        : offered.length || review.length ? `KBridge copies only your selection. Your originals stay in ${from.name}.`
                          : 'Choose the items you want to copy into KBridge.'}
                  </QuestionHeader>
                </div>
                {!!offered.length && <SourceSummary items={result ? offered.filter(item => result.brought.includes(item.key)) : offered}
                  disabled={working} onOpen={choose} />}
                {!working && review.length > 0 && <>
                  <p class={styles.review}>Not selected. Review these items individually before bringing them.</p>
                  <SourceSummary items={review} disabled={false} onOpen={choose} />
                </>}
                <div ref={told} class={styles.after}>
                  <p class={view.showProgress || result ? styles.said : undefined}>
                    {replaces && 'Your selection replaces existing versions in KBridge. '}
                    {off && `Disabled items in ${from.name} are skipped. `}
                    {differ > 0 && `${count(differ, 'existing version')} will be kept. `}
                    {!fresh && 'KBridge now uses its own copies. Items you skip will stop working here. '}
                    You can bring more later in Customize{'\u00a0→\u00a0'}Sources.
                  </p>
                  {view.showProgress && <p>KBridge will notify you when the transfer finishes.</p>}
                  {result && !lost && !signedOut
                    && <p>Review your setup or bring more items in Customize → Sources.</p>}
                  <Outcome view={view} told onShow={choose} />
                </div>
              </div>
              <SourceTransferBar view={view} class={q.footer} outcome={false} onBring={() => void view.take(view.keys)} onDone={() => void close()} onLeave={() => void close()}
                start={<Button variant="ghost" disabled={!!progress} class={q.start} onClick={() => { choose(); dialog.current?.focus() }}>Choose items…</Button>}>{notNow}</SourceTransferBar>
            </>
          )}
      </div>
    </div>
  )
}
