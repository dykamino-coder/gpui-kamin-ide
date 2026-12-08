// What a webview view registers lives exactly as long as that view. VS Code
// disposes a view and resolves it again (hidden, moved, reloaded); pushing each
// resolve's registrations into the extension's subscriptions kept every dead
// view's disposables until the extension stopped. One ViewLifetimes per
// extension is pushed there once instead: it holds the live views only.

interface Disposable {
  dispose(): unknown
}

interface DisposableView {
  onDidDispose(listener: () => void): Disposable
}

export class ViewLifetimes implements Disposable {
  private live = new Set<Disposable>()

  /** Ties `items` to `view`: disposed with it, or at extension teardown. */
  bind(view: DisposableView, ...items: Disposable[]): void {
    let done = false
    const lifetime: Disposable = {
      dispose: () => {
        if (done) return
        done = true
        this.live.delete(lifetime)
        for (const item of items) {
          try {
            item.dispose()
          } catch (error) {
            console.warn('[bridge] view disposable failed:', error)
          }
        }
      },
    }
    this.live.add(lifetime)
    view.onDidDispose(() => lifetime.dispose())
  }

  /** Views alive now (for tests and diagnostics). */
  get size(): number {
    return this.live.size
  }

  dispose(): void {
    for (const lifetime of [...this.live]) lifetime.dispose()
  }
}
