// One xterm palette for chat and dashboard. Read the computed theme once per change.
// The renderer needs actual colours, not CSS var() expressions.
export function consolePalette(style?: Pick<CSSStyleDeclaration, 'getPropertyValue'>) {
  const pick = (...names: string[]) => {
    for (const name of names) {
      const value = style?.getPropertyValue(name).trim()
      if (value) return value
    }
    return undefined
  }
  // The host supplies an opaque sheet for LCD text. The browser owns its own ground.
  const background = pick('--kamin-page-ground', '--term-bg', '--bg-terminal', '--bg-primary')
  const foreground = pick('--term-fg', '--editor-fg', '--text-primary')
  const selection = pick('--term-selection', '--bg-overlay', '--bg-active')
  const red = pick('--term-red', '--accent-red')
  const green = pick('--term-green', '--accent-green')
  const yellow = pick('--term-yellow', '--accent-yellow')
  const blue = pick('--term-blue', '--accent-blue')
  const magenta = pick('--term-magenta', '--accent-purple')
  const cyan = pick('--term-cyan', '--accent-sapphire', '--accent-cyan')
  return {
    background,
    foreground,
    cursor: pick('--term-cursor', '--accent-primary', '--accent-blue'),
    cursorAccent: background,
    selectionBackground: selection,
    selectionInactiveBackground: selection,
    selectionForeground: foreground,
    black: pick('--term-black', '--bg-overlay', '--bg-active'),
    red, green, yellow, blue, magenta, cyan,
    white: pick('--term-white', '--text-secondary'),
    brightBlack: pick('--term-bright-black', '--text-muted'),
    brightRed: red,
    brightGreen: green,
    brightYellow: yellow,
    brightBlue: blue,
    brightMagenta: magenta,
    brightCyan: cyan,
    brightWhite: pick('--term-bright-white', '--text-primary'),
  }
}
