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
import { count, runsByItself, wasInUse } from './source-choice'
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
  const bridge = useBridge()
  const remote = useProgramQuestion({ kind: 'source', id: from.id, requested: !!choosing }, props.open !== false, reply => {
    if (reply.questionEnd === 'answered') return onClose(reply.left ?? 0)
    // The shell closed the sheet, possibly while a transfer was in flight.
    void bridge.getSourceOffer(from.id).then(async offer => {
      if (offer.running || !offer.list) return onClose(offer.left)
      await bridge.putOffSource(from.id)
      onClose(offer.left)
    }).catch(() => onClose(list.items.filter(item => item.state === 'new').length))
  })
  return remote ? null : <Offer {...props} />
}

function Offer({ from, list, fresh, open = true, choosing = false, onWork, onClose }: Props): JSX.Element | null {
  const bridge = useBridge()
  const view = useSource(from, list, wasInUse)
  const dialog = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLElement>(null)
  const told = useRef<HTMLDivElement>(null)
  // What was offered stays on the plate while it comes and after.
  const [offered] = useState(() => list.items.filter(wasInUse))
  const [picking, setPicking] = useState(choosing || !offered.length)
  const { result, progress, chosen, needed } = view
  const decided = !!result?.brought.length
  const working = !!progress || !!result
  useEffect(() => { onWork?.(working) }, [working])
  // In a low window what is told now may stand over or under the edge: the end stands on top, a failure below.
  useEffect(() => { if (working) (result && !result.failed.length ? head : told).current?.scrollIntoView({ block: 'nearest' }) }, [!progress, result])
  useEffect(() => { if (programDialog && open) tellDialog('ready') }, [open])
  useDialogFocus(open, dialog)
  const back = picking && !choosing && offered.length > 0 && !working
  useEscapeLayer(open, escapePriority.dialog, () => { if (back) leave(); else void close() }, () => dialog.current)

  function leave(): void {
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
    const putOff = bridge.putOffSource(from.id).catch(() => {}) // a failed write asks again next start
    if (programDialog) await putOff
    onClose(left)
  }

  if (!open) return null
  const taken = offered.filter(({ key }) => chosen.has(key) || needed.has(key)).length
  const off = list.items.some(({ state, off }) => state === 'new' && off)
  const differ = list.items.filter(({ state }) => state === 'changed' || state === 'both' || state === 'kept').length
  const came = result?.brought.length ?? 0
  const lost = result?.failed.length ?? 0
  const title = progress ? `Bringing your setup from ${from.name}`
    : lost ? `${count(lost, 'item')} from ${from.name} ${lost === 1 ? 'was' : 'were'} not brought`
      : result ? `Your setup from ${from.name} is here` : `Bring your setup from ${from.name}?`
  const notNow = <Button variant="ghost" onClick={() => void close()}>{decided ? 'Close' : 'Not now'}</Button>
  return (
    <div class={modal.overlay} onClick={event => { if (event.target === event.currentTarget) void close() }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="source-offer-title" tabIndex={-1}
        class={[modal.modal, styles.dialog, picking && styles.picking].filter(Boolean).join(' ')}>
        {picking
          ? (
            <>
              <header class={styles.pickHead}>
                {back && <Button size="icon" variant="ghost" icon="fa-arrow-left" aria-label="Back" data-tooltip="Back" onClick={leave} />}
                <div>
                  <h2 id="source-offer-title">Choose what to bring from {from.name}</h2>
                  <p>It is copied to ~/.kbridge. {from.folder} stays as it is.</p>
                </div>
              </header>
              <SourcePicker view={view} />
              <SourceTransferBar view={view} onBring={() => void view.take(view.keys)} onDone={() => void close()} onLeave={() => void close()}>{notNow}</SourceTransferBar>
            </>
          )
          : (
            <>
              <div class={styles.body}>
                <header ref={head} class={styles.head}>
                  <h2 id="source-offer-title">{title}</h2>
                  <p>
                    {result
                      ? came ? `${count(came, 'item')} ${came === 1 ? 'was' : 'were'} brought and ${came === 1 ? 'works' : 'work'} here now.` : 'What is here is as it was before.'
                      : fresh
                        ? `What you have in ${from.name} can work here too. It is copied, and ${from.name} stays as it is.`
                        : `Until now it was used straight from ${from.name}. Now KBridge keeps copies of its own, and ${from.name} stays as it is.`}
                  </p>
                </header>
                <SourceSummary items={offered} disabled={working} onOpen={choose} />
                <div ref={told} class={styles.after}>
                  <div class={working ? styles.said : undefined}>
                    {(off || differ > 0) && (
                      <p>
                        {off && `What is turned off in ${from.name} is left out. `}
                        {differ > 0 && `${count(differ, 'item')} you already have here in another version ${differ === 1 ? 'stays' : 'stay'} as before.`}
                      </p>
                    )}
                    <p>{fresh ? 'If not now, nothing is copied.' : 'If not now, all this stops working here.'} You can bring it any time in Customize{'\u00a0→\u00a0'}Sources.</p>
                  </div>
                  {progress && <p>This can take a few minutes. You can close this window and go on working: it goes on, and you are told when all is here.</p>}
                  {result && <Outcome view={view} told onShow={choose} />}
                </div>
              </div>
              {offered.some(runsByItself) && <p class={[styles.trust, working && styles.said].filter(Boolean).join(' ')}>Hooks run commands on this computer by themselves: bring them only if you trust them.</p>}
              <SourceTransferBar view={view} outcome={false} onBring={() => void view.take(view.keys)} onDone={() => void close()} onLeave={() => void close()}
                label={taken === offered.length ? 'Bring everything' : undefined}
                start={<Button variant="ghost" class={styles.start} onClick={() => { choose(); dialog.current?.focus() }}>Choose…</Button>}>{notNow}</SourceTransferBar>
            </>
          )}
      </div>
    </div>
  )
}
