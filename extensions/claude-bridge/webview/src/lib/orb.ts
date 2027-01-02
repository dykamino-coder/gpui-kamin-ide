// The sign of a wait: dots in a net on a ball that turns. The program draws the
// same ball with the same arithmetic (`crates/shell/src/ui/orb/net.rs`), so that one
// takes over from the other: `orb.fixture.json` holds both to it. The ball is the
// same three times around: a third of its turn is all there is to draw.

/** Pictures in a third of the turn, and how long each of them stands. */
export const ORB_STEPS = 60
export const ORB_STEP_MS = 70
const LEAN = 0.42
const LINE = 0.7

export interface Ball { size: number; dots: number; dot: [back: number, gain: number] }
export const LARGE: Ball = { size: 60, dots: 15, dot: [0.6, 0.9] }
export const SMALL: Ball = { size: 24, dots: 7, dot: [0.5, 0.6] }

/** In a panel lower than this the chat has the small one. */
export const LOW_PANEL = 420

type Dot = [number, number, number]

function net(ball: Ball): { dots: Dot[]; lines: [number, number][] } {
  const dots = Array.from({ length: ball.dots * 3 }, (_, at): Dot => {
    const row = Math.floor(at / 3)
    const y = 1 - 2 * (row + 0.5) / ball.dots
    const round = Math.sqrt(1 - y * y)
    // The golden angle for three spirals, and a little off it: a net that is too
    // even looks like a grid.
    const turn = row * 0.79998 + Math.sin(row * 7.3) * 0.16 + at % 3 * 2 * Math.PI / 3
    return [Math.cos(turn) * round, y, Math.sin(turn) * round]
  })
  const near = 4.25 / Math.sqrt(dots.length)
  const lines: [number, number][] = []
  dots.forEach((a, i) => dots.forEach((b, j) => {
    if (j > i && Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) < near) lines.push([i, j])
  }))
  return { dots, lines }
}

const within = (value: number, top: number) => value < 0 ? 0 : value > top ? top : value

/** The pictures of the ball in a square with `side` points: for a step, how much
 *  each of them is covered, 0 to 255. */
export function orbPictures(ball: Ball, side: number): (step: number) => Uint8ClampedArray {
  const { dots, lines } = net(ball)
  const scale = side / ball.size, middle = side / 2, reach = (ball.size / 2 - 2) * scale
  const leanSin = Math.sin(LEAN), leanCos = Math.cos(LEAN)
  const through = new Float64Array(side * side)
  const cover = (x: number, y: number, share: number) => {
    if (share > 0 && x >= 0 && x < side && y >= 0 && y < side) through[y * side + x]! *= 1 - share
  }
  const dot = ([x, y, depth]: Dot) => {
    const edge = (ball.dot[0] + ball.dot[1] * depth) * scale + 0.5, ink = 0.2 + 0.8 * depth
    for (let row = Math.floor(y - edge); row <= Math.floor(y + edge); row++) {
      for (let at = Math.floor(x - edge); at <= Math.floor(x + edge); at++) {
        const dx = at + 0.5 - x, dy = row + 0.5 - y
        cover(at, row, ink * within(edge - Math.sqrt(dx * dx + dy * dy), 1))
      }
    }
  }
  // Along the longer way, the few points across it at each step.
  const width = LINE * scale, half = (width + 1) / 2, full = Math.min(width, 1)
  const line = (a: Dot, b: Dot) => {
    const ink = 0.05 + 0.15 * (a[2] + b[2])
    const flat = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])
    const along = flat ? 0 : 1, across = flat ? 1 : 0
    const [from, to] = a[along] <= b[along] ? [a, b] : [b, a]
    const length = to[along] - from[along]
    if (length < 1e-6) return
    const slope = (to[across] - from[across]) / length
    const straight = 1 / Math.sqrt(1 + slope * slope), band = half / straight
    for (let step = Math.floor(from[along]); step <= Math.floor(to[along]); step++) {
      // The ends cover only a part of their point.
      const part = Math.min(step + 1, to[along]) - Math.max(step, from[along])
      const centre = from[across] + slope * (step + 0.5 - from[along])
      for (let to = Math.floor(centre - band); to <= Math.floor(centre + band); to++) {
        const share = ink * part * within(half - Math.abs(to + 0.5 - centre) * straight, full)
        if (flat) cover(step, to, share)
        else cover(to, step, share)
      }
    }
  }
  return step => {
    const turn = 2 * Math.PI / 3 * step / ORB_STEPS, sin = Math.sin(turn), cos = Math.cos(turn)
    const seen = dots.map(([x, y, z]): Dot => {
      const across = x * cos + z * sin, deep = z * cos - x * sin
      return [middle + across * reach, middle + (y * leanCos - deep * leanSin) * reach, (deep * leanCos + y * leanSin + 1) / 2]
    })
    through.fill(1)
    for (const [a, b] of lines) line(seen[a]!, seen[b]!)
    seen.forEach(dot)
    const covered = new Uint8ClampedArray(through.length)
    for (let i = 0; i < covered.length; i++) covered[i] = Math.floor(255 * (1 - through[i]!) + 0.5)
    return covered
  }
}
