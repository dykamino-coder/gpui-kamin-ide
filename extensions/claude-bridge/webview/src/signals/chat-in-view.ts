import { signal } from '@preact/signals'

/** The page shows its open chat; the browser can have another panel or the settings in its place. */
export const chatInView = signal(true)
