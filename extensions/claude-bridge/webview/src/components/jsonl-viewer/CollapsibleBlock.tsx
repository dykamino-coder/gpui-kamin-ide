import type { JSX } from 'preact'
import { useState } from 'preact/hooks'

interface CollapsibleBlockProps {
  label: string
  content: string
  color: string
}

/** A block of context, closed at first. Open, it shows the whole text and scrolls. */
export function CollapsibleBlock({ label, content, color }: CollapsibleBlockProps): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div class="context-block">
      <button class="service-data-toggle" type="button" aria-expanded={open} style={{ color }} onClick={() => setOpen(!open)}>
        <i class={`fas fa-chevron-${open ? 'up' : 'down'}`} aria-hidden="true" />
        {label}
      </button>
      {open && <div class="context-block-text" tabIndex={0} role="region" aria-label={label}>{content}</div>}
    </div>
  )
}