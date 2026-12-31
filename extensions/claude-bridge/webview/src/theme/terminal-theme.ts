// Resolved again on a light/dark change or a new host palette of the same kind.
import type { ITheme } from '@xterm/xterm'
import { consolePalette } from '@kamin/bridge-ui/terminal-console/index'

export function buildTerminalTheme(): ITheme {
  return consolePalette(getComputedStyle(document.documentElement))
}
