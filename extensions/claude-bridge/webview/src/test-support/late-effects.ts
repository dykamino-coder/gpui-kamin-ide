//! Preact runs the cleanups of an unmounted component after the next paint. A test file that
//! ends right after `render(null, root)` left them to a timer, which could fire when `document`
//! was gone already: every test passed and the run failed.
import { afterAll } from 'vitest'

/** Runs every effect and cleanup that waits for a paint, now. */
export async function runLateEffects(): Promise<void> {
  const [{ h, render }, { useEffect }, { act }] = await Promise.all([
    import('preact'), import('preact/hooks'), import('preact/test-utils'),
  ])
  // Preact keeps one queue, and `act` empties all of it when an effect was added inside.
  const Last = () => { useEffect(() => {}, []); return null }
  const root = document.createElement('div')
  await act(() => { render(h(Last, null), root) })
  await act(() => { render(null, root) })
}

if (typeof document !== 'undefined') afterAll(runLateEffects)
