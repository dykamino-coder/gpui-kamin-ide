// Solid areas in a native page pass through SPRITE_KEYED. An unequal fraction
// of the picture in each channel can turn a grey photograph red under a card.
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const src = path.resolve(__dirname, '..')
const read = (file: string) => fs.readFileSync(path.resolve(src, file), 'utf8')
const repo = (file: string) => read('../../../../' + file)
const rgb = (hex: string) => Array.from(Buffer.from(hex.replace('#', ''), 'hex'))
const css = read('theme/kamin-bridge.css')
const skins = repo('crates/shell/src/theme/skins.rs')
const palette = repo('crates/theme/src/palette.rs')
const bridge = JSON.parse(repo('builtin-extensions/claude-bridge/themes/claude-bridge-dark.json'))

function backgrounds() {
  const themes = [...skins.matchAll(/name: "([^"]+)",\s+from: "[^"]+",\s+dark: (\w+),\s+colors: "(#\w+) /g)]
    .map(([, name, dark, sheet]) => ({ name, dark: dark === 'true', sheet: rgb(sheet) }))
  expect(themes).toHaveLength(Number(skins.match(/SKINS: \[Skin; (\d+)\]/)![1]))
  for (const [, sheet] of palette.matchAll(/bg_base: Color::hex\(0x(\w+)\)/g)) {
    const dark = rgb(sheet)[0] < 128
    themes.push({ name: dark ? 'Kamin Dark' : 'Kamin Light', dark, sheet: rgb(sheet) })
  }
  // The closest stop below editor.background in this extension is its sidebar.
  themes.push({ name: bridge.name, dark: true, sheet: rgb(bridge.colors['sideBar.background']) })
  return themes
}

it('keeps the same amount of grey behind a card, a row and a row inside a card', () => {
  const caps = [...css.matchAll(/--bg-(raised|surface): rgb\(from var\(--kamin-raise(?:-2)?\) var\(--panel-ink\) \/ min\(alpha, ([.\d]+)\)\)/g)]
  expect(caps.map(m => m[1])).toEqual(['raised', 'surface'])
  const [card, row] = caps.map(m => Number(m[2]))
  const dialog = Number(css.match(/--dialog-ground:[^;]+ (\d+)%\);/)![1]) / 100
  const faint = Number(repo('vendor/gpui-windows/src/shaders.hlsl').match(/VEIL_FAINT = ([.\d]+);/)![1])
  for (const { name, dark, sheet } of backgrounds()) {
    const channel = dark ? 255 : 0
    expect(css).toContain('vscode-' + (dark ? 'dark' : 'light') + ' { --panel-ink: ' + [channel, channel, channel].join(' '))
    for (const alpha of [card, row, card + row * (1 - card), card / 2, dialog, dialog + card * (1 - dialog)]) {
      const flat = sheet.map(key => {
        const pixel = Math.round(key + alpha * (channel - key))
        expect(Math.abs(pixel - key), name).toBeLessThanOrEqual(255 * faint)
        const kept = Math.min(pixel / Math.max(key, 1), (255 - pixel) / Math.max(255 - key, 1))
        return Math.round(pixel + (128 - key) * kept)
      })
      expect(Math.max(...flat) - Math.min(...flat), name).toBeLessThanOrEqual(1)
    }
  }
})

it('keeps the sidebar paint out of inline cards and previews', () => {
  const plugins = 'components/customize/plugins/'
  expect(read(plugins + 'PluginCard.module.css')).toMatch(/\.card\s*\{[^}]*background: var\(--bg-raised\)/)
  expect(read(plugins + 'PluginContentsPreview.module.css')).toMatch(/\.body\s*\{[^}]*background: transparent/)
  expect(read('theme/components/widgets.css')).toMatch(/\.widget-card\s*\{[^}]*background: var\(--bg-raised\)/)
  for (const file of ['components/jsonl-viewer/SystemEntry.tsx', 'theme/components/widgets.css',
    'components/terminal/TerminalPanel.module.css', 'utils/markdown-html.ts']) {
    expect(read(file), file).not.toMatch(/background:\s*var\(--bg-sidebar\)/)
  }
})
