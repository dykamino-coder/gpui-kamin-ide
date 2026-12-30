import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll } from "vitest"
import { JsonStore } from "./json-store.js"

/** Call once at suite registration. Only remove directories this suite created. */
export function testDirectories(): () => string {
  const owned: string[] = []
  afterAll(() => {
    // Storage and session tests leave debounced writes pending until host exit.
    JsonStore.flushAllSync()
    for (const dir of owned) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  return () => {
    const dir = mkdtempSync(join(tmpdir(), "kamin-host-test-"))
    owned.push(dir)
    return dir
  }
}

/** Gate one mocked filesystem operation without pausing the test thread. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
