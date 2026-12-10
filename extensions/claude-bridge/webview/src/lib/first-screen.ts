// A page's requests go to the host one at a time, each behind the one before,
// and every reply it gets is acknowledged on that same line. Reads the first
// screen does not need (the editor's selection, MCP status, plugin approvals,
// the machine id, skills, …) used to fill that line ahead of the chat's own
// history: they are asked once the chat shows its first rows instead.
// A page that never draws rows (no tab, a failure) lets them go after a while.

type Ask = (...args: unknown[]) => Promise<unknown>

let shown = false
const waiting: Array<() => void> = []
let safety: ReturnType<typeof setTimeout> | undefined

export function firstScreenShown(): void {
  if (shown) return
  shown = true
  if (safety !== undefined) clearTimeout(safety)
  for (const run of waiting.splice(0)) run()
}

export function isFirstScreenShown(): boolean {
  return shown
}

/** The named reads of `bridge` wait for the first screen (or `safetyMs`). */
export function holdUntilFirstScreen(bridge: Record<string, unknown>, names: readonly string[], safetyMs = 1500): void {
  if (shown) return
  safety ??= setTimeout(firstScreenShown, safetyMs)
  for (const name of names) {
    const ask = bridge[name] as Ask | undefined
    if (typeof ask !== 'function') continue
    bridge[name] = (...args: unknown[]) =>
      shown ? ask(...args) : new Promise((resolve, reject) => waiting.push(() => void ask(...args).then(resolve, reject)))
  }
}

/** For tests: a fresh page. */
export function resetFirstScreen(): void {
  shown = false
  waiting.length = 0
  if (safety !== undefined) clearTimeout(safety)
  safety = undefined
}
