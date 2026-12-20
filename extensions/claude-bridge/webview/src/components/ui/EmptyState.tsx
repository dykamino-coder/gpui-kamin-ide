import type { JSX } from 'preact'

interface Props {
  icon?: string         // FontAwesome class without 'fa-' prefix, e.g. 'fa-list-check'
  title: string         // first line, e.g. "No active plan."
  hint?: string | JSX.Element // second line, smaller + dimmer
}

/** One status line by default; optional context for lists that need it. */
export function EmptyState({ icon, title, hint }: Props): JSX.Element {
  if (!icon && !hint) {
    return (
      <div style="display:flex;align-items:center;justify-content:center;flex:1;color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;padding:24px">
        {title}
      </div>
    )
  }

  return (
    <div style="display:flex;padding:18px 14px;color:var(--text-muted);font-size:var(--fs-base);text-align:center;line-height:var(--lh-base);flex-direction:column;align-items:center">
      {icon && <i class={`fas ${icon}`} style="font-size:var(--fs-2xl);opacity:0.4;display:block;margin-bottom:var(--space-2)" />}
      {title}
      {hint && (
        <>
          <br />
          <span style="color:var(--text-disabled);font-size:var(--fs-sm)">{hint}</span>
        </>
      )}
    </div>
  )
}
