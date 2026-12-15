import type { JSX } from 'preact'
import { useEffect } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { setTurnStepsMode, turnStepsMode, type TurnStepsLayoutBridge } from '../../signals/turn-steps'
import styles from './HideSystemLinesButton.module.css'

// One page-wide shortcut however many chat headers are mounted (split panes):
// a listener per header would toggle twice and cancel out.
let holders = 0
let shortcutBridge: TurnStepsLayoutBridge | undefined
function onShortcut(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.code !== 'KeyE') return
  event.preventDefault()
  setTurnStepsMode(turnStepsMode.value === 'expanded' ? 'folded' : 'expanded', shortcutBridge)
}
function holdShortcut(bridge: TurnStepsLayoutBridge): () => void {
  shortcutBridge = bridge
  if (holders++ === 0) window.addEventListener('keydown', onShortcut)
  return () => {
    if (--holders === 0) window.removeEventListener('keydown', onShortcut)
  }
}

/** Expand / collapse every turn's steps in one click (Ctrl+Shift+E), and keep
 *  that as the default. After "expand all" browser find sees every step. */
export function TurnStepsButton(): JSX.Element {
  const bridge = useBridge()
  const expanded = turnStepsMode.value === 'expanded'
  const label = expanded ? 'Collapse all steps (Ctrl+Shift+E)' : 'Expand all steps (Ctrl+Shift+E)'
  const toggle = (): void => setTurnStepsMode(turnStepsMode.value === 'expanded' ? 'folded' : 'expanded', bridge)

  useEffect(() => holdShortcut(bridge), [bridge])

  return (
    <button
      type="button"
      class={['header-btn', styles.button, expanded ? styles.active : ''].filter(Boolean).join(' ')}
      data-tooltip={label}
      aria-label={label}
      aria-pressed={expanded}
      onClick={toggle}
    >
      <i class={`fas ${expanded ? 'fa-compress' : 'fa-list-check'}`} aria-hidden="true" />
      {expanded ? 'Collapse all steps' : 'Expand all steps'}<kbd>Ctrl+Shift+E</kbd>
    </button>
  )
}
