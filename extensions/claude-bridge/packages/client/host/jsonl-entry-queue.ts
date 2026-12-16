// Ceiling on how many entries ride in ONE IPC. Coalescing without a size cap
// just trades "many small tasks" for "one enormous task": a session replay
// delivers thousands of entries inside a single BATCH_MS window, and the whole
// pile went out in one `webContents.send` → one postMessage → the renderer had
// to JSON.parse + structured-clone MEGABYTES on its main thread in a single
// uninterruptible task. Measured in the wild: `[FREEZE] renderer main-thread
// silent 3410ms, lastCh=kamin:webview:post, heap=7MB, counts=[]` — one message,
// tiny heap, no flood: pure payload size. Chunk the flush and yield between
// chunks so the renderer can pump its message queue (Windows marks a process
// "not responding" at ~5s without one).
export const MAX_ENTRIES_PER_IPC = 150

// Consume large replays without shifting the remaining array on every send
// or passing an entire transcript as function arguments.
export class EntryQueue {
  private rows: unknown[] = []
  private head = 0

  get length(): number { return this.rows.length - this.head }

  append(entries: readonly unknown[]): void {
    for (const entry of entries) this.rows.push(entry)
  }

  take(): unknown[] {
    const end = Math.min(this.rows.length, this.head + MAX_ENTRIES_PER_IPC)
    const chunk = this.rows.slice(this.head, end)
    this.rows.fill(undefined, this.head, end)
    this.head = end
    if (end === this.rows.length || (end >= 4096 && end * 2 >= this.rows.length)) {
      this.rows = this.rows.slice(end)
      this.head = 0
    }
    return chunk
  }
}
