import { lastAntigravityModels, loadAntigravityModels, type AgyModel } from './antigravity-catalog'

/** A cold catalog failure must not strand a rendered interactive prompt.
 * Reuse the catalog's shared read; bounded retry and screen refresh belong to
 * the session lifecycle, so no timer survives a closed session. */
export class AntigravityModelReadiness {
  private observed: AgyModel[] | null = null
  private pending = false
  private retryAt = 0

  poll(refresh: () => void): void {
    const models = lastAntigravityModels()
    if (models) {
      if (models !== this.observed) {
        this.observed = models
        refresh()
      }
      return
    }
    if (this.pending || Date.now() < this.retryAt) return
    this.pending = true
    this.retryAt = Date.now() + 30_000
    void loadAntigravityModels()
      .then(
        () => this.poll(refresh),
        () => {},
      )
      .finally(() => (this.pending = false))
  }
}
