import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { SourceList } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { useDialogFocus } from '../../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../../lib/escape-router'
import { onPageShown } from '../../../lib/page-shown'
import { showToast } from '../../../signals/toasts'
import { hasToken } from '../../../signals/ui'
import { Button } from '../../ui/Button'
import { SourcePicker } from './SourcePicker'
import { SourceTransferBar } from './SourceTransferBar'
import { count, idleHooks, wasInUse } from './source-choice'
import { useSource } from './useSource'
import styles from './Sources.module.css'

const SHOWN_HOOKS = 5

/** The question itself. `onClose(left)`: how many things were put off. */
export function SourceOfferDialog({ list, onClose }: { list: SourceList; onClose: (left: number) => void }): JSX.Element {
  const bridge = useBridge()
  const view = useSource('claude', list, wasInUse)
  const dialog = useRef<HTMLDivElement>(null)
  const idle = idleHooks(view.items)
  const decided = !!view.result?.brought.length
  useDialogFocus(true, dialog)
  useEscapeLayer(true, escapePriority.dialog, () => { void close() }, () => dialog.current)

  async function close(): Promise<void> {
    if (view.progress) return
    if (decided) return onClose(0)
    const left = view.items.filter(({ state }) => state === 'new').length
    onClose(left)
    try { await bridge.putOffSource('claude') } catch { /* it is asked again at the next start */ }
  }

  async function bring(): Promise<void> {
    const result = await view.take(view.keys)
    if (!result || result.failed.length) return
    const signIn = view.items.filter(item => item.signInAgain && result.brought.includes(item.key)).map(({ name }) => name)
    showToast({
      type: 'success', title: 'Claude Code', duration: signIn.length ? 12_000 : undefined,
      message: `${count(result.brought.length, 'item')} brought into Bridge.${signIn.length ? ` Sign in again in Customize → MCP Servers: ${signIn.join(', ')}.` : ''}`,
    })
    onClose(0)
  }

  return (
    <div class={styles.overlay}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="source-offer-title" tabIndex={-1} class={styles.dialog}>
        <div class={styles.top}>
          <h2 id="source-offer-title">Bring your things from Claude Code</h2>
          <p>
            Bridge now works with its own copies in ~/.kbridge and no longer with those in ~/.claude, which stay as they are.
            What it used until now is selected.
          </p>
          {idle.length > 0 && (
            <div class={styles.warning} role="note">
              <i class="fas fa-triangle-exclamation" aria-hidden="true" />
              <div class={styles.outcome}>
                <div><b>These hooks do not run until you bring them:</b></div>
                {idle.slice(0, SHOWN_HOOKS).map((hook, index) => <div key={index} class={styles.hook} title={hook}>{hook}</div>)}
                {idle.length > SHOWN_HOOKS && <div>and {idle.length - SHOWN_HOOKS} more</div>}
              </div>
            </div>
          )}
        </div>
        <SourcePicker view={view} />
        <SourceTransferBar view={view} onBring={() => void bring()}>
          <Button variant="ghost" onClick={() => void close()}>{decided ? 'Close' : 'Not now'}</Button>
        </SourceTransferBar>
      </div>
    </div>
  )
}

/** Asked once, at the first start with something in Claude Code. */
export function SourceOfferModal(): JSX.Element | null {
  const bridge = useBridge()
  const [list, setList] = useState<SourceList>()

  useEffect(() => {
    const read = () => { void bridge.getSourceOffer('claude').then(offer => setList(current => current ?? offer.list), () => { /* asked at the next start */ }) }
    if (!document.hidden) read()
    return onPageShown(read)
  }, [bridge])

  if (!list || hasToken.value !== true) return null
  return (
    <SourceOfferDialog list={list} onClose={(left) => {
      setList(undefined)
      if (left) showToast({ type: 'info', title: 'Claude Code', message: `${count(left, 'item')} not brought. Choose them any time in Customize → Sources.` })
    }} />
  )
}
