/** The client's console drew the output up to `total` (the server's running count of this connection). */
export interface SessionDrawnFrame {
  type: 'session:drawn'
  total: number
}

/** A page draws this console and lacks what it printed before (answered by a `session:output` with `screen`). */
export interface SessionConsoleRequestFrame {
  type: 'session:console-request'
}

/** The view belongs to this process. Late reports never wake its replacement. */
export type ConsoleFrame =
  | SessionDrawnFrame
  | SessionConsoleRequestFrame
  | { type: 'session:console-visible'; sessionId: string; visible: boolean }
