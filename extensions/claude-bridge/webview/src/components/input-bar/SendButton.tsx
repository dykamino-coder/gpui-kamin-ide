import type { JSX } from 'preact'

export type SendMode = 'send' | 'queue' | 'stop'

interface SendButtonProps {
  mode: SendMode
  queueCount: number
  onClick: () => void
  disabled?: boolean
  /** Replaces the default tooltip of the send mode while a turn is running. */
  hint?: string
}

// While a turn runs, Enter queues the draft for the next turn; say so where the
// user looks before pressing it, and name the clarification shortcut when the
// engine accepts one (its own button may be squeezed out on a narrow panel).
export function sendHint(busy: boolean, canSteer: boolean): string | undefined {
  if (!busy) return undefined
  return canSteer
    ? 'Queue for the next turn (Enter) · Alt+M clarifies the current turn'
    : 'Queue for the next turn (Enter)'
}

const CONFIG: Record<SendMode, { icon: string; tooltip: string; className: string }> = {
  send:  { icon: 'fas fa-arrow-up',     tooltip: 'Send (Enter)',           className: 'send-btn' },
  queue: { icon: 'fas fa-layer-group',   tooltip: 'Queue — will send when ready', className: 'send-btn send-btn-queue' },
  stop:  { icon: 'fas fa-stop',          tooltip: 'Stop (interrupt)',       className: 'send-btn send-btn-stop' },
}

export function SendButton({ mode, queueCount, onClick, disabled, hint }: SendButtonProps): JSX.Element {
  const cfg = CONFIG[mode]
  return (
    <button
      class={cfg.className}
      data-tooltip={mode === 'send' && hint ? hint : cfg.tooltip}
      type="button"
      aria-label={mode === 'stop' ? 'Stop' : 'Send'}
      disabled={disabled}
      onClick={onClick}
      style={mode === 'send' ? undefined : undefined}
    >
      <i class={cfg.icon} />
      {mode === 'queue' && queueCount > 0 && (
        <span style="position:absolute;top:-4px;right:-4px;background:var(--accent-purple);color:var(--bg-primary);font-size:var(--fs-xs);font-weight:700;border-radius:50%;width:16px;height:16px;display:flex;align-items:center;justify-content:center">
          {queueCount}
        </span>
      )}
    </button>
  )
}
