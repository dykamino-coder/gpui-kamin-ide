/** Private output batching lifecycle; reset on attachment changes, dispose on teardown. */
export interface OutputDebounce {
  reset(): void
  dispose(): void
  /** The client has drawn console output up to this `total` of the current connection. */
  taken(total: unknown): void
  /** Keeps the output back from the client; off sends what was kept. */
  hold(on: boolean): void
  /** Characters at the end of the output buffer that the client is still to be sent. */
  unsent(): number
}
