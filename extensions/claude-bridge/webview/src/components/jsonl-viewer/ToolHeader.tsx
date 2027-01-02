import type { ComponentChildren, JSX } from 'preact'
import { useRef } from 'preact/hooks'
import { compactNumber } from '@kamin/bridge-contracts/number-format'
import { Button } from '../ui/Button'
import styles from './ToolHeader.module.css'

interface Props {
  bodyId: string
  expanded: boolean
  onChange: (expanded: boolean) => void
}

interface HeaderProps extends Props {
  kind: 'tool' | 'result' | 'prompt'
  error?: boolean
  children: ComponentChildren
}

// Текст рядом с кнопкой можно выделять. Вложенная ссылка получает свой клик,
// а Enter и пробел обрабатывает только нативная кнопка.
export function ToolHeader({ kind, bodyId, expanded, onChange, error, children }: HeaderProps): JSX.Element {
  const label = bodyId + '-header'
  const button = useRef<HTMLButtonElement>(null)
  const prompt = kind === 'prompt'
  const arrow = (
    <Button size="bare" buttonRef={button} class={`${styles.toggle} ${kind}-arrow`}
      aria-labelledby={label} aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined}
      onClick={() => onChange(!expanded)}
    >
      <i aria-hidden="true" class={error ? 'fas fa-circle-xmark' : prompt && expanded ? 'fas fa-chevron-down' : 'fas fa-chevron-right'}
        style={error ? 'color:var(--accent-red)' : undefined} />
    </Button>
  )
  return (
    <span id={label} class={`${styles.header} ${kind}-header`} onClick={event => {
      const header = event.currentTarget
      if (event.defaultPrevented || (event.target as Element).closest('a, button, [role="link"]')) return
      const selection = header.ownerDocument.getSelection()
      if (selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(header)) return
      button.current?.focus({ preventScroll: true })
      onChange(!expanded)
    }}>
      {kind !== 'tool' && arrow}
      {children}
      {kind === 'tool' && arrow}
    </span>
  )
}

export function ResultHeader({ length, error, ...props }: Props & { length: number; error?: boolean }): JSX.Element {
  return (
    <ToolHeader kind="result" error={error} {...props}>
      {' '}Result{' '}
      <span style={`color:${error ? 'var(--accent-red)' : 'var(--text-disabled)'};font-size:var(--fs-xs)`}>
        {compactNumber(length)} chars
      </span>
    </ToolHeader>
  )
}
