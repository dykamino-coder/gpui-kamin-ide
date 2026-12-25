import type { IPty } from 'node-pty'

export type ViewportPty = Pick<IPty, 'cols' | 'rows' | 'resize' | 'onExit'>

/** Runs `run` with the terminal at least this large: a CLI leaves out of a small
 *  one what the server has to read. The size the client asks for meanwhile is
 *  kept, and set when `run` ends. */
export async function withViewport<T>(
  pty: ViewportPty,
  least: { cols?: number; rows: number },
  run: () => Promise<T>,
): Promise<T> {
  const resize = pty.resize
  let width = pty.cols
  let height = pty.rows
  let exited = false
  const exit = pty.onExit(() => {
    exited = true
  })
  pty.resize = (cols, rows) => {
    width = cols
    height = rows
    const w = Math.max(least.cols ?? 0, cols)
    const h = Math.max(least.rows, rows)
    if (!exited && (pty.cols !== w || pty.rows !== h)) resize.call(pty, w, h)
  }
  try {
    pty.resize(width, height)
    return await run()
  } finally {
    pty.resize = resize
    exit.dispose()
    if (!exited && (pty.cols !== width || pty.rows !== height)) pty.resize(width, height)
  }
}
