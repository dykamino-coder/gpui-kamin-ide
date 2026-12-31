// The theme the person chose for this browser. The page needs it before the
// renderer is there: to sign in, and while the host does not answer. Without a
// choice the page follows the system, and nothing is kept.
import type { ThemeChoice } from '../theme/apply-theme'

const KEY = 'bridge-theme'

export function savedTheme(): Exclude<ThemeChoice, 'system'> | undefined {
  try {
    const saved = localStorage.getItem(KEY)
    return saved === 'dark' || saved === 'light' ? saved : undefined
  } catch { return undefined }
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, choice)
  } catch { /* the choice lasts as long as this page */ }
}

/** Until the renderer applies the theme; without a choice the style sheet follows the system. */
export function showSavedTheme(): void {
  const theme = savedTheme()
  if (theme) document.documentElement.setAttribute('data-theme', theme)
  const gate = document.getElementById('workspace-gate')
  const media = window.matchMedia?.('(prefers-color-scheme: light)')
  if (!gate || !media) return
  const sync = () => gate.toggleAttribute('data-system-light', media.matches)
  sync()
  media.addEventListener('change', sync)
}
