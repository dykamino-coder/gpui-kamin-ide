import { ORB_STEP_MS, ORB_STEPS, orbPictures, type Ball } from './orb'

/** The pictures lie on one sheet, so many beside each other. */
const ACROSS = 10
/** Drawn at a time, and how many are ready before they are due: a wait that ends
 *  soon does not draw the whole sheet, and a page that is busy has some left. */
const AT_ONCE = 4
const AHEAD = 12

const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches ||
  // The program draws without a graphics card (`motion_css.rs`).
  !!document.getElementById('__kaminReducedMotion') ||
  // Over a remote desktop (`still_block`).
  (window as { __kaminStill?: boolean }).__kaminStill === true

/** Turn the ball on `canvas` until the returned function is called. All balls of
 *  the window, also those of the program, go by the clock of the day and are at
 *  the same picture. The compositor moves the sheet: no script runs for it. */
export function turnOrb(canvas: HTMLCanvasElement, ball: Ball, side: number, scale: number): () => void {
  const sheet = canvas.getContext('2d')
  if (!sheet) return () => {}
  const stands = still()
  const [across, down] = stands ? [1, 1] : [ACROSS, ORB_STEPS / ACROSS]
  canvas.width = side * across
  canvas.height = side * down
  canvas.style.width = `${String(canvas.width / scale)}px`
  const picture = orbPictures(ball, side), image = new ImageData(side, side)
  const draw = (step: number) => {
    const covered = picture(step)
    for (let i = 0; i < covered.length; i++) image.data[i * 4 + 3] = covered[i]!
  }
  const put = (step: number) => {
    sheet.putImageData(image, step % across * side, Math.floor(step / across) * side)
  }
  // Only what is drawn takes the colour.
  const ink = () => {
    sheet.globalCompositeOperation = 'source-atop'
    sheet.fillStyle = getComputedStyle(canvas).color
    sheet.fillRect(0, 0, canvas.width, canvas.height)
  }
  const themes = new MutationObserver(ink)
  themes.observe(document.documentElement, { attributeFilter: ['class', 'data-theme', 'style'] })
  if (stands) {
    draw(0)
    put(0)
    ink()
    return () => themes.disconnect()
  }
  const first = Math.floor(Date.now() / ORB_STEP_MS) % ORB_STEPS
  draw(first)
  // Until its own picture is drawn a step has this one: the ball stands then, and
  // does not vanish.
  for (let step = 0; step < ORB_STEPS; step++) put(step)
  ink()
  let drawn = 1
  let timer = setTimeout(function more() {
    for (const end = Math.min(drawn + AT_ONCE, ORB_STEPS); drawn < end; drawn++) {
      const step = (first + drawn) % ORB_STEPS
      draw(step)
      put(step)
    }
    ink()
    if (drawn < ORB_STEPS) timer = setTimeout(more, drawn < AHEAD ? 0 : AT_ONCE * ORB_STEP_MS)
  })
  const place = (step: number) => ({
    offset: step / ORB_STEPS,
    easing: 'steps(1)',
    transform: `translate(${String(-(step % ACROSS) * side / scale)}px,${String(-(Math.floor(step / ACROSS) % down) * side / scale)}px)`,
  })
  const lap = ORB_STEPS * ORB_STEP_MS
  const turning = canvas.animate(Array.from({ length: ORB_STEPS + 1 }, (_, step) => place(step)), { duration: lap, iterations: Infinity })
  turning.startTime = performance.now() - Date.now() % lap
  return () => {
    clearTimeout(timer)
    themes.disconnect()
    turning.cancel()
  }
}