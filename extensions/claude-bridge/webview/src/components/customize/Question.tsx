import type { ComponentChildren, JSX, RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import { programDialog, tellDialog } from '../../lib/program-question'
import styles from './Question.module.css'

/** Only navigation and opening declarations change the requested size.
 * Selection, filtering and transfer updates keep the current frame. */
export function useQuestionSize(dialog: RefObject<HTMLDivElement | null>, open: boolean,
  layout: 'summary' | 'list' | ReadonlySet<string>): void {
  useLayoutEffect(() => {
    const page = dialog.current
    if (!programDialog || !open || !page) return
    let live = true
    void document.fonts.ready.then(() => {
      if (!live) return
      if (layout === 'list') return tellDialog('ready', { height: 620 })
      // The initial, hidden viewport need not have the final sheet width.
      const body = page.firstElementChild
      const previous = body?.scrollTop
      const saved = page.style.cssText
      page.style.cssText = 'width:650px;max-width:none;height:max-content;max-height:none'
      const height = page.getBoundingClientRect().height
      page.style.cssText = saved
      if (body && previous) body.scrollTop = previous
      tellDialog('ready', { height: Math.ceil(height) })
    })
    return () => { live = false }
  }, [open, layout])
}

interface Props {
  id: string
  title: string
  icon: string
  children: ComponentChildren
}

export function QuestionHeader({ id, title, icon, children }: Props): JSX.Element {
  return (
    <header class={styles.heading}>
      <span class={styles.sign} aria-hidden="true"><i class={`fas ${icon}`} /></span>
      <div>
        <h2 id={id}>{title}</h2>
        <p id={`${id}-description`}>{children}</p>
      </div>
    </header>
  )
}
