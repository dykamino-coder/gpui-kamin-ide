import type { ComponentChildren, JSX, RefObject } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import { programDialog, tellDialog } from '../../lib/program-question'
import styles from './Question.module.css'

/** Measure the page once before the shell reveals it. Later edits, details,
 * filtering and transfer updates scroll inside the same sheet. */
export function useQuestionSize(dialog: RefObject<HTMLDivElement | null>, open: boolean, list = false): void {
  useLayoutEffect(() => {
    const page = dialog.current
    if (!programDialog || !open || !page) return
    let live = true
    void document.fonts.ready.then(() => {
      if (!live) return
      // The initial, hidden viewport need not have the final sheet width.
      const saved = page.style.cssText
      page.style.cssText = 'width:650px;max-width:none;height:max-content;max-height:none'
      const height = page.getBoundingClientRect().height
      page.style.cssText = saved
      tellDialog('ready', { height: list ? 620 : Math.ceil(height) })
    })
    return () => { live = false }
  }, [open, list])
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
