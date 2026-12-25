/** Coordinates belong to the rendered viewport, never to scrollback text. */
export interface TerminalCursor {
  row: number
  column: number
}
