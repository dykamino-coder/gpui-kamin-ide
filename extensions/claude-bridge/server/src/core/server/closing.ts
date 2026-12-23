// The server is stopping. Its process outlives its sessions by seconds (engine
// runtimes, the database): a client that reconnects meanwhile gets no session
// here, since it would die with the process, unfinished and unannounced.
let closing = false

export const serverClosing = (): boolean => closing

/** Once in a server's life; a test that plays the next server takes it back. */
export function setServerClosing(value = true): void {
  closing = value
}

export const SERVER_CLOSING = 'The Bridge server is restarting.'
/** RFC 6455 registry: the server restarts, the client may reconnect. */
export const SERVICE_RESTART_CLOSE_CODE = 1012
