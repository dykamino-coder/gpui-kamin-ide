import type headless from '@xterm/headless'

/** Coordinates belong to the rendered viewport, never to scrollback text. */
export interface TerminalCursor {
  row: number
  column: number
}

export function terminalFrame(terminal: headless.Terminal) {
  const buffer = terminal.buffer.active
  return {
    lines: Array.from(
      { length: terminal.rows },
      (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '',
    ),
    cursor: { row: buffer.baseY + buffer.cursorY - buffer.viewportY, column: buffer.cursorX },
  }
}
