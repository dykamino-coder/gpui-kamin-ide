// Where a chat's time goes while it opens, in the page's own performance
// timeline (DevTools > Performance shows the same measures):
//   chat:ingest     a transcript batch is read into the store
//   chat:render     the viewer builds and commits its rows (markdown included)
//   chat:markdown   markdown and code highlighting inside that render
//   chat:layout     style and layout of the committed rows
//   chat:first-rows the first commit that shows rows of the open chat
// plus every long task (> 50 ms) the browser reports. `chatPerfSummary()` adds
// them up; the probe and the tests read it.

type Span = { name: string; start: number; duration: number }

/** Optional local performance probe. Counts commits without collecting content. */
export function componentRendered(name: 'viewer' | 'row' | 'live-turn'): void {
  if (typeof window !== 'undefined') window.chatRenderProbe?.(name)
}

const LIMIT = 2000
const spans: Span[] = []
const longTasks: Span[] = []
let markdownMs = 0
let firstRowsAt: number | null = null

function keep(list: Span[], span: Span): void {
  list.push(span)
  if (list.length > LIMIT) list.splice(0, list.length - LIMIT)
}

// A recorded DevTools trace keeps each measure and mark as it happens; the
// page's own buffer has no limit, so they leave it at once (`spans` is the
// bounded copy the summary reads).
function measure(name: string, start: number, end = performance.now()): void {
  keep(spans, { name, start, duration: end - start })
  try {
    performance.measure(name, { start, end })
    performance.clearMeasures(name)
  } catch {
    /* an old engine without measure options: the summary still has it */
  }
}

function mark(name: string): void {
  try {
    performance.mark(name)
    performance.clearMarks(name)
  } catch {
    /* not supported */
  }
}

const nextFrame = (run: () => void): void => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
  else setTimeout(run, 0)
}

/** Time `run` as `name`. */
export function timed<T>(name: string, run: () => T): T {
  const start = performance.now()
  try {
    return run()
  } finally {
    measure(name, start)
  }
}

/** Markdown is rendered inside the viewer's render: its time is added up
 *  and reported with the commit it belongs to. */
export function timedMarkdown<T>(run: () => T): T {
  const start = performance.now()
  try {
    return run()
  } finally {
    markdownMs += performance.now() - start
  }
}

/** The viewer committed a render that began at `start`: report it, the
 *  markdown inside it, and — at the next frame, where the browser lays the
 *  rows out anyway — the layout of what it committed. Reading a layout
 *  property here instead forced one more layout per render. */
export function renderCommitted(start: number, rows: number): void {
  const committed = performance.now()
  measure('chat:render', start, committed)
  if (markdownMs > 0) {
    keep(spans, { name: 'chat:markdown', start, duration: markdownMs })
    markdownMs = 0
  }
  nextFrame(() => measure('chat:layout', committed))
  if (rows > 0 && firstRowsAt === null) {
    firstRowsAt = performance.now()
    mark('chat:first-rows')
  }
}

/** A new chat is shown: its first rows are timed again. */
export function chatOpened(): void {
  firstRowsAt = null
  markdownMs = 0
  mark('chat:open')
}

try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) keep(longTasks, { name: 'longtask', start: e.startTime, duration: e.duration })
  }).observe({ type: 'longtask', buffered: true })
} catch {
  /* no long-task timing in this engine */
}

export interface ChatPerfSummary {
  firstRowsMs: number | null
  totals: Record<string, { count: number; ms: number; maxMs: number }>
  longTasks: { count: number; maxMs: number; over100: number }
}

/** Totals since `from` (ms on the page clock; 0 = since the page started). */
export function chatPerfSummary(from = 0): ChatPerfSummary {
  const totals: ChatPerfSummary['totals'] = {}
  for (const s of spans) {
    if (s.start < from) continue
    const t = (totals[s.name] ??= { count: 0, ms: 0, maxMs: 0 })
    t.count++
    t.ms += s.duration
    t.maxMs = Math.max(t.maxMs, s.duration)
  }
  const tasks = longTasks.filter((s) => s.start >= from)
  return {
    firstRowsMs: firstRowsAt === null ? null : firstRowsAt - from,
    totals,
    longTasks: {
      count: tasks.length,
      maxMs: Math.max(0, ...tasks.map((s) => s.duration)),
      over100: tasks.filter((s) => s.duration > 100).length,
    },
  }
}

declare global {
  interface Window {
    chatPerfSummary?: typeof chatPerfSummary
    chatRenderProbe?: (name: 'viewer' | 'row' | 'live-turn') => void
  }
}
if (typeof window !== 'undefined') window.chatPerfSummary = chatPerfSummary
