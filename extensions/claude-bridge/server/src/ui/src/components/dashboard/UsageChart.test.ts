import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('../shared/Strip', () => ({ Strip: 'strip' }))
// INC-2026-0015: a quick change of the period left "Yearly" over the hourly
// answer of an older request. The component itself renders here: its own
// buttons, its own fetches; answers come in the order the test gives them.

type Node = { type: unknown; props: Record<string, unknown> & { children?: unknown } }
const effects = vi.hoisted(() => [] as (() => unknown)[])
const jsx = vi.hoisted(() => (type: unknown, props: unknown) => ({ type, props }))
vi.mock('preact/jsx-runtime', () => ({ Fragment: 'fragment', jsx, jsxs: jsx }))
vi.mock('preact/jsx-dev-runtime', () => ({ Fragment: 'fragment', jsxDEV: jsx }))
vi.mock('preact/hooks', () => ({
  useEffect: (run: () => unknown) => void effects.push(run),
  useRef: () => ({ current: null }),
  useState: (value: unknown) => [value, () => {}],
}))
vi.mock('./engine', async () => {
  const { signal } = await import('@preact/signals')
  return { engineFilter: signal('all'), EngineFilterTabs: 'engine-filter' }
})

interface Asked {
  url: string
  answer: (points: unknown[]) => void
  fail: () => void
}
let asked: Asked[] = []
let UsageChart: () => unknown

function nodes(tree: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(tree)) for (const child of tree) nodes(child, out)
  else if (tree && typeof tree === 'object' && 'props' in tree) {
    const node = tree as Node
    if (typeof node.type === 'function') return nodes(node.type(node.props), out)
    out.push(node)
    nodes(node.props.children, out)
  }
  return out
}
const textOf = (node: Node): string =>
  [node.props.children]
    .flat(9)
    .filter((c) => typeof c !== 'object')
    .join('')
/** What the user sees: the marked period, and the spinner, the empty note or the totals. */
function shown() {
  const all = nodes(UsageChart())
  effects.length = 0
  const classed = (name: string) => all.filter((n) => String(n.props.class ?? '').includes(name))
  return {
    period: textOf(all.find((n) => n.props['aria-pressed'] === true)!),
    loading: classed('fa-spinner').length > 0,
    empty: all.some((n) => textOf(n) === 'No usage data'),
    failed: all.some((n) => n.props.role === 'alert'),
    totals: classed('legendValue').map(textOf),
  }
}
const pick = (label: string) =>
  (nodes(UsageChart()).find((n) => n.type === 'button' && textOf(n) === label)!.props.onClick as () => void)()
/** The page opens the chart: the component mounts and its effects run. */
function open() {
  effects.length = 0
  UsageChart()
  for (const run of effects.splice(0)) run()
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const point = (period: string, tokens: number) => ({
  period,
  userName: 'synthetic',
  inputTokens: tokens,
  outputTokens: 0,
})
const HOUR = '2026-06-15 12'
const MONTH = '2026-06'

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:30:00Z') })
  vi.resetModules()
  asked = []
  const { api } = await import('../../services/api-client')
  vi.spyOn(api, 'getUserTimeSeries').mockImplementation(
    (period = '', days = 0) =>
      new Promise((resolve, reject) =>
        asked.push({
          url: `${period}/${days}`,
          answer: (points) => resolve(points as never),
          fail: () => reject(new Error('offline')),
        }),
      ),
  )
  UsageChart = (await import('./UsageChart')).UsageChart
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('an older answer that comes last changes neither the numbers nor the spinner', async () => {
  open()
  pick('Yearly')
  expect(asked.map((a) => a.url)).toEqual(['hour/1', 'month/400'])
  asked[0]!.answer([point(HOUR, 7)])
  await settle()
  expect(shown()).toMatchObject({ period: 'Yearly', loading: true })
  asked[1]!.answer([point(MONTH, 900)])
  await settle()
  expect(shown()).toEqual({ period: 'Yearly', loading: false, empty: false, failed: false, totals: ['900 tokens'] })

  pick('Daily')
  pick('Yearly')
  asked[3]!.answer([point(MONTH, 901)])
  await settle()
  asked[2]!.answer([point(HOUR, 8)])
  await settle()
  expect(shown()).toEqual({ period: 'Yearly', loading: false, empty: false, failed: false, totals: ['901 tokens'] })
})

it('a late failure of an older request keeps the shown numbers; the failure of the last one says so', async () => {
  open()
  pick('Yearly')
  asked[1]!.answer([point(MONTH, 900)])
  await settle()
  asked[0]!.fail()
  await settle()
  expect(shown()).toMatchObject({ loading: false, totals: ['900 tokens'] })
  pick('Daily')
  asked[2]!.fail()
  await settle()
  expect(shown()).toEqual({ period: 'Daily', loading: false, empty: false, failed: true, totals: [] })
  pick('Try again')
  asked[3]!.answer([])
  await settle()
  expect(shown()).toEqual({ period: 'Daily', loading: false, empty: true, failed: false, totals: [] })
})

it('an answer that comes after the page was left does not replace what the next visit asked for', async () => {
  open()
  open()
  asked[1]!.answer([point(HOUR, 20)])
  await settle()
  asked[0]!.answer([point(HOUR, 10)])
  await settle()
  expect(shown()).toMatchObject({ period: 'Daily', loading: false, totals: ['20 tokens'] })
})
