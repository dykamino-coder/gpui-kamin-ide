import { lastAntigravityModels, loadAntigravityModels, type AgyModel } from './antigravity-catalog'
import { onModelCatalogChanged } from './model-catalog-events'
import { registeredTimers } from '../utils/registered-timers'
const timers = registeredTimers('catalog.readiness')

const waiting = new Set<AntigravityModelReadiness>()
let unsubscribe: (() => void) | undefined
let pending = false
let retryAt = 0
let retry: ReturnType<typeof setTimeout> | undefined

function refreshWaiting(): void {
  for (const reader of waiting) reader.check()
}

function request(): void {
  if (!waiting.size || pending) return
  if (Date.now() < retryAt) {
    retry ??= timers
      .setTimeout(() => {
        retry = undefined
        request()
      }, retryAt - Date.now())
      .unref()
    return
  }
  timers.clearTimeout(retry)
  retry = undefined
  pending = true
  retryAt = Date.now() + 30_000
  void loadAntigravityModels()
    .then(refreshWaiting, () => {})
    .finally(() => {
      pending = false
      if (waiting.size && !lastAntigravityModels()) request()
    })
}

/** One shared catalog request/retry, subscribed only while a rendered prompt
 * needs its first model list. Success, close and session replacement detach. */
export class AntigravityModelReadiness {
  private observed: AgyModel[] | null = null
  private refresh?: () => void
  private stopped = false

  private detach(): void {
    waiting.delete(this)
    if (waiting.size) return
    unsubscribe?.()
    unsubscribe = undefined
    timers.clearTimeout(retry)
    retry = undefined
  }

  close(): void {
    this.stopped = true
    this.refresh = undefined
    this.detach()
  }

  check(): boolean {
    const models = lastAntigravityModels()
    if (!models || this.stopped) return false
    this.detach()
    if (models !== this.observed) {
      this.observed = models
      this.refresh?.()
    }
    return true
  }

  poll(refresh: () => void): void {
    if (this.stopped) return
    this.refresh = refresh
    if (this.check()) return
    waiting.add(this)
    unsubscribe ??= onModelCatalogChanged(refreshWaiting)
    // Recheck after subscribing so an already-published catalog is not lost.
    if (!this.check()) request()
  }
}
