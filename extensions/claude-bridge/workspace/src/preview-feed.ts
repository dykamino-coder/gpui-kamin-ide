// One host-side observer of preview state for every connected browser view.
// Browsers used to poll GET /preview/state once a second each; now the host
// pushes descriptor changes at once and samples the entry fingerprint (the
// remount fallback for dev servers without HMR) once per interval for all views,
// and only while a remote is mounted and someone listens.
import type { PreviewSnapshot, WorkspacePreview } from './preview.js'

export interface PreviewFeed {
  /** Delivers the current state promptly, then every change. Returns unsubscribe. */
  subscribe(listener: (state: PreviewSnapshot) => void): () => void
  close(): void
}

export function createPreviewFeed(preview: WorkspacePreview, intervalMs = 1000): PreviewFeed {
  const listeners = new Set<(state: PreviewSnapshot) => void>()
  let last: PreviewSnapshot | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: AbortController | undefined
  let closed = false

  function deliver(listener: (state: PreviewSnapshot) => void, state: PreviewSnapshot): void {
    try { listener(structuredClone(state)) } catch { /* one view cannot stop the others */ }
  }

  function reset(): void {
    clearTimeout(timer)
    timer = undefined
    last = undefined
    active?.abort()
    active = undefined
  }

  function publish(build: string | null): void {
    const state = last = { descriptor: preview.copy(), build, available: build !== null }
    for (const listener of [...listeners]) {
      if (state !== last) break // Another subscriber replaced the descriptor during delivery.
      if (listeners.has(listener)) deliver(listener, state)
    }
  }

  async function sample(): Promise<void> {
    if (closed || !listeners.size || active) return
    const owner = active = new AbortController()
    try {
      const build = await preview.fingerprint(owner.signal)
      if (owner !== active || last?.build === build) return
      publish(build)
    } catch { /* Keep polling after a transient dev server error. */ }
    finally {
      if (owner === active) {
        active = undefined
        if (preview.remoteName && listeners.size && !closed) {
          timer = setTimeout(() => { void sample() }, intervalMs)
          timer.unref?.()
        }
      }
    }
  }

  const detach = preview.onChange(change => {
    if (change === 'props') {
      // The first probe reads the latest props on completion. Subsequent
      // edits reuse the sampled build without interrupting the polling cycle.
      if (last) publish(last.build)
      return
    }
    reset()
    void sample()
  })
  return {
    subscribe(listener) {
      if (closed) return () => {}
      listeners.add(listener)
      if (last) deliver(listener, last)
      else void sample()
      return () => {
        listeners.delete(listener)
        if (!listeners.size) reset()
      }
    },
    close() {
      closed = true
      detach()
      listeners.clear()
      reset()
    },
  }
}
