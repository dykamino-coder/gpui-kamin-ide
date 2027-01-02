//! Одни часы на все видимые метки. Последняя строка снимает и обработчик, и таймер.
import { computed, signal } from '@preact/signals'
import { useMemo } from 'preact/hooks'

const minute = 60_000
let timer: number | undefined
function tick() { clock.value = Date.now() }
function visibility() {
  window.clearInterval(timer)
  timer = undefined
  if (!document.hidden) {
    tick()
    timer = window.setInterval(tick, minute)
  }
}
const clock = signal(0, {
  watched() {
    document.addEventListener('visibilitychange', visibility)
    visibility()
  },
  unwatched() {
    document.removeEventListener('visibilitychange', visibility)
    window.clearInterval(timer)
    timer = undefined
  },
})

function age(start: number) {
  const minutes = Math.max(0, Math.floor(((clock.value || Date.now()) - start) / minute))
  if (!Number.isFinite(minutes)) return ''
  if (minutes < 1) return 'now'
  if (minutes < 60) return minutes + 'm'
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h'
  return Math.floor(minutes / 1440) + 'd'
}

export function SessionAge({ createdAt }: { createdAt: string }) {
  const label = useMemo(() => {
    const start = Date.parse(createdAt)
    return computed(() => age(start))
  }, [createdAt])
  return <span class="session-time" title={createdAt}>{label.value}</span>
}
