//! Порядок меняется только со снимком чатов. Выбор и прокрутка читают готовые позиции.
import { computed } from '@preact/signals'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ghostPinnedTabs, orderedTopTabs, pendingPick } from '../../signals/tabs'

export const gap = 2
export const minPitch = 132 + gap
const maxPitch = 200 + gap
const margin = 3

export const tabSequence = computed(() => {
  const ordered = orderedTopTabs.value
  const rows = [
    ...ghostPinnedTabs.value.map(chat => ({ chat, sleeping: true as const, key: 'sleep:' + chat.id })),
    ...ordered.map(chat => ({ chat, sleeping: false as const, key: chat.id })),
  ]
  return { rows, positions: new Map(rows.map((row, i) => [row.key, i])), ordered }
})

export function rtl(view: HTMLElement) {
  return getComputedStyle(view).direction === 'rtl'
}

export function useTabWindow(sequence: typeof tabSequence.value, selected: number, stop: number, dragged: number) {
  const { rows, positions } = sequence
  const count = rows.length
  const choice = rows[selected]?.key
  const pick = pendingPick.value
  const previous = useRef({ rows, choice, selected, pick, width: -1 })
  const strip = useRef<HTMLDivElement>(null)
  const [first, setFirst] = useState(0)
  const [width, setWidth] = useState(0)
  // Внешняя полоса сжимается в шапке. Дорожка шире неё только на минимуме.
  const preferred = Math.max(0, count * maxPitch - gap)
  const extent = Math.min(preferred, Math.max(width, count * minPitch - gap))
  const pitch = count ? (extent + gap) / count : maxPitch
  const pending = useRef<number | null>(null)
  function sync() {
    const view = strip.current!
    // Оставляем запас с обеих сторон и сдвигаем окно реже, чем на каждом слоте.
    setFirst(Math.round(Math.abs(view.scrollLeft) / (pitch * margin)) * margin)
  }
  function reveal(index: number) {
    const view = strip.current!
    if (index < 0) return
    if (!view.clientWidth) {
      setFirst(index)
      return
    }
    const left = index * pitch
    const offset = Math.abs(view.scrollLeft)
    const next = Math.min(left, Math.max(offset, left + pitch - gap - view.clientWidth))
    if (next !== offset) view.scrollLeft = rtl(view) ? -next : next
    sync()
  }
  useLayoutEffect(() => {
    const view = strip.current!
    const measure = () => setWidth(view.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(measure)
    resize.observe(view)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = { rows, choice, selected, pick, width }
    const view = strip.current!
    const offset = Math.abs(view.scrollLeft)
    const wasVisible = old.selected * pitch >= offset && (old.selected + 1) * pitch - gap <= offset + width
    if (choice !== old.choice || width !== old.width || (pick && pick !== old.pick && pick.tab === choice)
      || (wasVisible && old.selected !== selected && (old.rows.length === count || !offset))) {
      reveal(selected)
    } else if (old.rows.length !== count && view.scrollLeft) {
      // Спящие добавляются слева. Сохраняем видимый чат и долю его обрезанного края.
      const at = Math.floor(Math.abs(view.scrollLeft) / pitch)
      const anchor = old.rows[at]
      const next = anchor && positions.get(anchor.key)
      if (next !== undefined && next !== at) {
        view.scrollLeft += (next - at) * pitch * Math.sign(view.scrollLeft)
      }
    }
    if (view.clientWidth) sync()
  }, [rows, pick, width, choice])

  // Дальняя цель Home/End сначала попадает в окно, затем получает фокус до отрисовки.
  function focus(index: number) {
    pending.current = index
    reveal(index)
    const node = strip.current!.querySelector<HTMLElement>('[aria-posinset="' + (index + 1) + '"]')
    if (node) {
      pending.current = null
      node.focus({ preventScroll: true })
    }
  }
  useLayoutEffect(() => {
    if (pending.current !== null) focus(pending.current)
  })

  const start = Math.max(0, Math.min(count - 1, first) - margin)
  const end = Math.min(count, first + Math.ceil(width / pitch) + 1 + margin)
  const indices = new Set<number>()
  for (let i = start; i < end; ++i) indices.add(i)
  for (const i of [selected, stop, dragged]) if (i >= 0 && i < count) indices.add(i)
  const visible = [...indices].sort((a, b) => a - b)
  const slots = useTabSlots(rows, visible)
  return { strip, sync, focus, indices: visible, slots, pitch, preferred, extent }
}

// При прокрутке новые чаты получают узлы вышедших за край. Удерживаемые
// вкладки сохраняют свои узлы. При замене списка ключи не переиспользуем.
function useTabSlots(rows: typeof tabSequence.value.rows, visible: number[]) {
  const last = useRef({ rows, slots: new Map<string, number>(), next: 0 })
  const { slots } = last.current
  const current = new Map<string, number>()
  let next = last.current.next
  const free = new Set<number>(rows === last.current.rows ? slots.values() : [])
  for (const index of visible) {
    const key = rows[index]!.key
    const slot = slots.get(key)
    if (slot !== undefined) {
      current.set(key, slot)
      free.delete(slot)
    }
  }
  const recycled = free.values()
  for (const index of visible) {
    const key = rows[index]!.key
    if (!current.has(key)) current.set(key, recycled.next().value ?? next++)
  }
  last.current = { rows, slots: current, next }
  return current
}
