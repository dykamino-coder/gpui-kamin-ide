import type { IPty } from 'node-pty'

// At 111×8 agy hides even the loaded gateway row. Keep /mcp at least as
// large as the standard session viewport until Esc returns to the prompt.
export async function withGatewayViewport<T>(pty: IPty, run: () => Promise<T>): Promise<T> {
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
    const w = Math.max(120, cols)
    const h = Math.max(40, rows)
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
