import { signal, effect } from '@preact/signals'

export type Theme = 'dark' | 'light'
export const theme = signal<Theme>(
  (typeof localStorage !== 'undefined' ? (localStorage.getItem('bridge-theme') as Theme) : null) || 'dark',
)
effect(() => {
  document.documentElement.setAttribute('data-theme', theme.value)
  localStorage.setItem('bridge-theme', theme.value)
})
export function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
}

// Selected token from the right-sidebar Users list. When null the
// dashboard shows the global Stats card; when set it shows that
// token's per-token stats + per-token sessions list (with download).
export const selectedTokenId = signal<string | null>(null)
export function selectTokenId(id: string | null) {
  selectedTokenId.value = id
}
