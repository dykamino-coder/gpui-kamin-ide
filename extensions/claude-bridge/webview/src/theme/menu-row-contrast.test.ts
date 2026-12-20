import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// Every menu row with secondary text (a description, the chat's model on an
// engine row, a command's id), in every theme and every row state, keeps that
// text readable: WCAG AA, 4.5:1 against the row's background in that state.
// The colours are resolved from the stylesheets as shipped, over the theme
// variables each host injects — the IDE's from its palette (crates/theme) by
// its mapping (crates/shell/src/ui/webview_theme.rs), the browser client's
// from browser-theme.css — so a change in any of them is checked here.

const SRC = path.resolve(__dirname, '..')
const REPO = path.resolve(SRC, '../../../..')
const read = (file: string) => fs.readFileSync(path.resolve(SRC, file), 'utf8')

interface Rule { selectors: string[]; decls: Map<string, string> }

function parse(css: string): Rule[] {
  const rules: Rule[] = []
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = new Map<string, string>()
    for (const d of m[2]!.split(';')) {
      const at = d.indexOf(':')
      if (at > 0) decls.set(d.slice(0, at).trim(), d.slice(at + 1).trim())
    }
    rules.push({ selectors: splitTop(m[1]!.trim()), decls })
  }
  return rules
}

/** Splits on the commas outside parentheses. */
function splitTop(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1 }
  }
  out.push(text.slice(start).trim())
  return out.map(s => s.replace(/\s+/g, ' '))
}

/** The declarations of the rules naming `selector` exactly, in source order. */
function declsOf(rules: Rule[], selector: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const r of rules) if (r.selectors.includes(selector)) for (const [k, v] of r.decls) out.set(k, v)
  return out
}

/** A container's custom properties: its own rules and `:where(...)` lists naming it. */
function containerDecls(rules: Rule[], container: string): Map<string, string> {
  const out = new Map<string, string>()
  const where = (s: string) => s.startsWith(':where(') && splitTop(s.slice(7, -1)).includes(container)
  // Zero specificity first, so the container's own rules win as in the browser.
  for (const r of rules) if (r.selectors.some(where)) for (const [k, v] of r.decls) out.set(k, v)
  for (const r of rules) if (r.selectors.includes(container)) for (const [k, v] of r.decls) out.set(k, v)
  return out
}

// ── Colours ─────────────────────────────────────────────────────────────

type Rgba = [number, number, number, number]

function resolve(value: string, vars: Map<string, string>, depth = 0): string {
  if (depth > 40) throw new Error(`var() cycle in ${value}`)
  const m = value.match(/var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]*))?\)/)
  if (!m) return value
  // The innermost var() first: find its full extent by parentheses.
  const start = value.indexOf('var(')
  let depthP = 0
  let end = start
  for (let i = start; i < value.length; i++) {
    if (value[i] === '(') depthP++
    else if (value[i] === ')') { depthP--; if (depthP === 0) { end = i; break } }
  }
  const inner = value.slice(start + 4, end)
  const comma = splitTop(inner)
  const name = comma[0]!
  const fallback = comma.length > 1 ? comma.slice(1).join(', ') : undefined
  const own = vars.get(name)
  const replaced = own !== undefined ? resolve(own, vars, depth + 1) : fallback !== undefined ? resolve(fallback, vars, depth + 1) : undefined
  if (replaced === undefined) throw new Error(`${name} is not defined`)
  return resolve(value.slice(0, start) + replaced + value.slice(end + 1), vars, depth + 1)
}

function color(text: string): Rgba {
  const t = text.trim()
  if (t === 'transparent') return [0, 0, 0, 0]
  let m = t.match(/^#([0-9a-f]{6})$/i)
  if (m) return [0, 2, 4].map(i => parseInt(m![1]!.slice(i, i + 2), 16) / 255).concat(1) as Rgba
  m = t.match(/^#([0-9a-f]{3})$/i)
  if (m) return [...m[1]!].map(c => parseInt(c + c, 16) / 255).concat(1) as Rgba
  m = t.match(/^rgba?\(([^)]*)\)$/)
  if (m) {
    const [r, g, b, a] = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number)
    return [r! / 255, g! / 255, b! / 255, a ?? 1]
  }
  m = t.match(/^color-mix\(\s*in srgb\s*,([\s\S]*)\)$/)
  if (m) {
    const [one, two] = splitTop(m[1]!)
    const part = (s: string): [Rgba, number | null] => {
      const p = s.match(/^([\s\S]*?)\s+([\d.]+)%$/)
      return p ? [color(p[1]!), Number(p[2]) / 100] : [color(s), null]
    }
    const [c1, p1] = part(one!)
    const [c2, p2] = part(two!)
    const w1 = p1 ?? (p2 === null ? 0.5 : 1 - p2)
    const w2 = 1 - w1
    // Premultiplied, as CSS Color 5 mixes.
    const alpha = c1[3] * w1 + c2[3] * w2
    if (alpha === 0) return [0, 0, 0, 0]
    const ch = (i: number) => (c1[i]! * c1[3] * w1 + c2[i]! * c2[3] * w2) / alpha
    return [ch(0), ch(1), ch(2), alpha]
  }
  throw new Error(`unsupported colour ${t}`)
}

function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3]
  return [0, 1, 2].map(i => top[i]! * a + under[i]! * (1 - a)).concat(1) as Rgba
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

// ── Themes: what each host injects ──────────────────────────────────────

/** The IDE's `--vscode-*` variables for its palette, as webview_theme.rs maps them. */
function ideVars(light: boolean): Map<string, string> {
  const palette = fs.readFileSync(path.join(REPO, 'crates/theme/src/palette.rs'), 'utf8')
  const mapping = fs.readFileSync(path.join(REPO, 'crates/shell/src/ui/webview_theme.rs'), 'utf8')
  const block = palette.split(light ? 'pub const LIGHT: Palette' : 'pub const DARK: Palette')[1]!.split('};')[0]!
  const field = (name: string) => {
    const m = block.match(new RegExp(`\\b${name}:\\s*Color::hex\\(0x([0-9a-f]{6})\\)`, 'i'))
    if (!m) throw new Error(`palette field ${name} not found`)
    return `#${m[1]}`
  }
  const vars = new Map<string, string>()
  for (const m of mapping.matchAll(/put\("([\w-]+)",\s*hx\(p\.(\w+)\)\)/g)) vars.set(`--vscode-${m[1]}`, field(m[2]!))
  expect(vars.get('--vscode-foreground')).toBeDefined()
  return vars
}

function browserVars(light: boolean): Map<string, string> {
  return declsOf(parse(read('browser/shell/browser-theme.css')), `[data-theme="${light ? 'light' : 'dark'}"]`)
}

/** The root variables of a webview in a theme, in the order the roots import them. */
function rootVars(light: boolean, host: Map<string, string>): Map<string, string> {
  const theme = light ? 'light' : 'dark'
  const vars = new Map<string, string>()
  const layer = (file: string, selector: string) => {
    for (const [k, v] of declsOf(parse(read(file)), selector)) if (k.startsWith('--')) vars.set(k, v)
  }
  layer('theme/variables.css', ':root')
  layer(`theme/${theme}-theme.css`, `[data-theme="${theme}"]`)
  layer('theme/kamin-bridge.css', `[data-theme="${theme}"]`)
  for (const [k, v] of host) vars.set(k, v)
  return vars
}

const THEMES = [
  { name: 'KaminIDE dark', light: false, host: () => ideVars(false) },
  { name: 'KaminIDE light', light: true, host: () => ideVars(true) },
  { name: 'browser dark', light: false, host: () => browserVars(false) },
  { name: 'browser light', light: true, host: () => browserVars(true) },
]

// ── Menus: their rows, row states and secondary text ────────────────────

interface Menu {
  name: string
  files: string[]
  container: string
  row: string
  /** Row state → the selector that puts a row in it; '' is the resting row. */
  states: Record<string, string>
  /** The highlighted states, which must use the highlight colour. */
  highlighted: string[]
  secondary: string[]
}

const MENUS: Menu[] = [
  {
    name: 'dropdown menus (model, effort, permissions)',
    files: ['theme/components/widgets.css', 'components/dropdown/ModelDropdown.module.css'],
    container: '.perm-menu',
    row: '.perm-option',
    states: {
      resting: '',
      hovered: '.perm-option:hover',
      'keyboard-focused': '.perm-option:focus-visible',
      'submenu open': '.perm-option[aria-expanded="true"]',
      selected: '.perm-option[aria-checked="true"]',
    },
    highlighted: ['hovered', 'keyboard-focused', 'submenu open'],
    secondary: ['.perm-option-desc', '.current'],
  },
  {
    name: 'slash command menu',
    files: ['theme/components/widgets.css'],
    container: '.slash-autocomplete',
    row: '.slash-item',
    states: { resting: '', hovered: '.slash-item:hover', selected: '.slash-item.selected' },
    highlighted: ['hovered', 'selected'],
    secondary: ['.slash-item-desc'],
  },
  {
    name: 'command palette',
    files: ['theme/components/widgets.css', 'browser/shell/CommandPalette.css'],
    container: '.workspace-palette',
    row: '.workspace-palette-command',
    states: {
      resting: '',
      hovered: '.workspace-palette-command:hover',
      selected: '.workspace-palette-command[aria-selected="true"]',
    },
    highlighted: ['hovered', 'selected'],
    secondary: ['.workspace-palette-category', '.workspace-palette-id'],
  },
]

describe('menu rows keep their secondary text readable in every theme and row state', () => {
  for (const menu of MENUS) {
    const rules = menu.files.flatMap(file => parse(read(file)))
    const container = containerDecls(rules, menu.container)

    it(`${menu.name}: a highlighted row has its own secondary colour`, () => {
      const rest = declsOf(rules, menu.row).get('--menu-row-secondary')
      expect(rest).toBe('var(--menu-row-desc)')
      for (const state of menu.highlighted) {
        expect(declsOf(rules, menu.states[state]!).get('--menu-row-secondary'), state).toBe('var(--menu-row-desc-highlight)')
      }
      for (const selector of menu.secondary) {
        expect(declsOf(rules, selector).get('color'), selector).toBe('var(--menu-row-secondary)')
      }
    })

    for (const theme of THEMES) {
      it(`${menu.name}, ${theme.name}: >= 4.5:1 in every row state`, () => {
        const vars = rootVars(theme.light, theme.host())
        for (const [k, v] of container) if (k.startsWith('--')) vars.set(k, v)
        const page = color(resolve(vars.get('--bg-primary')!, vars))
        const containerBg = over(color(resolve(container.get('background') ?? 'transparent', vars)), page)
        const failures: string[] = []
        for (const [state, selector] of Object.entries(menu.states)) {
          const own = new Map(vars)
          const decls = new Map([...declsOf(rules, menu.row), ...(selector ? declsOf(rules, selector) : [])])
          for (const [k, v] of decls) if (k.startsWith('--')) own.set(k, v)
          const bgValue = decls.get('background')
          const bg = bgValue && bgValue !== 'none' ? over(color(resolve(bgValue, own)), containerBg) : containerBg
          for (const text of menu.secondary) {
            const fg = over(color(resolve(declsOf(rules, text).get('color')!, own)), bg)
            const ratio = contrast(fg, bg)
            if (ratio < 4.5) failures.push(`${state} ${text}: ${ratio.toFixed(2)}:1`)
          }
        }
        expect(failures).toEqual([])
      })
    }
  }

  it('the line on top of a model submenu reads on the menu background', () => {
    const rules = parse(read('components/dropdown/ModelDropdown.module.css'))
    expect(declsOf(rules, '.submenuNote').get('color')).toBe('var(--menu-row-desc)')
  })
})
