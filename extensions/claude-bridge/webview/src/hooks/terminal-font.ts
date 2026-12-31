/** The console measures a cell when it opens; a web font that comes later has
 *  other letters, and the last rows would leave the panel. */

interface FontTerminal { options: { fontFamily?: string; fontSize?: number } }
type Fonts = Pick<FontFaceSet, 'check' | 'load'>

/** Measures `terminal` again once its font is there, then calls `measured`. */
export function followConsoleFont(
  terminal: FontTerminal,
  fonts: Fonts | undefined,
  measured: () => void,
): () => void {
  const family = terminal.options.fontFamily ?? 'monospace'
  const font = `${terminal.options.fontSize ?? 13}px ${family}`
  let alive = true
  const again = (): void => {
    if (!alive) return
    // Only a changed option makes xterm measure.
    terminal.options.fontFamily = 'monospace'
    terminal.options.fontFamily = family
    measured()
  }
  if (fonts && !fonts.check(font)) void fonts.load(font).then(again, () => { /* the fallback stays */ })
  return () => { alive = false }
}
