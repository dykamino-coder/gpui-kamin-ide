import type { JSX } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { LOW_PANEL } from '../../lib/orb'
import { useWait } from '../../lib/wait-clock'
import { Orb } from './Orb'
import styles from './Orb.module.css'

/** A wait that lasts longer than this is named under the sign of a chat. */
const LONG_MS = 3000

/** The sign stands where the program has it in the same panel, on whole points of
 *  the screen. Over a column with the input below that is not the middle of what
 *  this input leaves. */
function useOnePlace() {
  const at = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = at.current!
    const column = box.closest('[data-chat-column]')
    if (typeof ResizeObserver === 'undefined') return
    // Runs after the layout of a frame and before its paint.
    const observer = new ResizeObserver(() => {
      const sign = box.firstElementChild as HTMLElement
      const own = box.getBoundingClientRect(), size = sign.getBoundingClientRect()
      const left = own.left + (own.width - size.width) / 2
      const top = own.top + (own.height - size.height) / 2
      let [across, to] = [left, top]
      if (column) {
        const panel = column.getBoundingClientRect()
        const foot = parseFloat(getComputedStyle(box).getPropertyValue('--wait-foot')) || 0
        // Beside the feed there is the room of its scroll bar.
        across = panel.left + (panel.width - size.width) / 2
        const room = Math.max(0, (own.height - size.height) / 2)
        to = Math.max(top - room, Math.min(top + room, panel.top + (panel.height - foot - size.height) / 2))
      }
      // A half goes down, as in the program (`ui/orb/mod.rs`).
      const whole = (place: number) => Math.floor(place * devicePixelRatio + 0.45) / devicePixelRatio
      sign.style.left = `${String(whole(across) - left)}px`
      sign.style.top = `${String(whole(to) - top)}px`
    })
    observer.observe(box)
    if (column) observer.observe(column)
    return () => observer.disconnect()
  }, [])
  return at
}

/** The wait of a whole panel. Nothing for the first moment, then one sign that
 *  stays where it is until the end: a component that takes over shows it as it
 *  was. `title` is only for who cannot see it. */
export function WaitingCue({ title, chat, since }: {
  title: string
  /** The large sign, and after a while a line under it. */
  chat?: boolean
  /** When a wait that begins here counts from (0: the start of the page). */
  since?: number
}): JSX.Element {
  const from = useWait(since)
  const at = useOnePlace()
  const [age] = useState(() => Math.round(performance.now() - from))
  return (
    <div ref={at} class={styles.waiting}>
      <div class={styles.sign}>
        <Orb title={title} large={chat && window.innerHeight >= LOW_PANEL} age={age} />
        {chat && <span class={styles.said} style={`--quiet:${String(LONG_MS - age)}ms`} aria-hidden="true">Connecting…</span>}
      </div>
    </div>
  )
}