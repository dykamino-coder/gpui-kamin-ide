import type { ComponentChildren, JSX } from 'preact'
import { STATUS_STYLES, type Status } from './status-styles'

interface StatusRowProps {
  status: Status
  label: string | undefined
  /** Shown in place of a missing label. */
  empty: string
  tip?: string | undefined
  children?: ComponentChildren
}

/** One step of the plan or of the to-do list: sign, text and state. */
export function StatusRow({ status, label, empty, tip, children }: StatusRowProps): JSX.Element {
  const style = STATUS_STYLES[status] ?? STATUS_STYLES.pending
  return (
    <div
      data-tooltip={tip || undefined}
      style={`
        display:flex;align-items:flex-start;gap:var(--space-2);
        padding:8px 8px;border-radius:var(--radius-sm);
        background:${style.bg};
        ${style.glow ? `box-shadow:${style.glow}` : ''}
      `}
    >
      <i class={style.icon} style={`color:${style.accent};font-size:var(--fs-base);margin-top:2px;flex-shrink:0${status === 'in_progress' ? ';animation:pulseIcon 1.6s ease-in-out infinite' : ''}`} />
      <div style="flex:1;min-width:0">
        <div
          style={`
            font-size:var(--fs-base);color:${style.text};line-height:var(--lh-normal);
            ${style.strike ? 'text-decoration:line-through;text-decoration-color:var(--tint-green-border)' : ''}
            word-break:break-word;
          `}
        >
          {label || <span style="color:var(--text-disabled);font-style:italic">{empty}</span>}
        </div>
        {children}
      </div>
      <span style={`font-size:var(--fs-xs);color:${style.accent};font-weight:700;letter-spacing:0.04em;margin-top:4px;flex-shrink:0;text-transform:uppercase`}>
        {style.label}
      </span>
    </div>
  )
}
