// Part of npm run test:ci. A new control, colour or time needs a shared implementation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { target, tokens } from './design-tokens.mjs'
import { audit, debt, prune, violations } from './design-audit.mjs'

test('Bridge and KaminADE use the same control metrics and motion tokens', () => {
  assert.equal(readFileSync(target, 'utf8').replaceAll('\r', ''), tokens())
  for (const path of ['webview/src/theme', 'server/src/ui/src/assets/styles']) {
    const file = new URL('../../extensions/claude-bridge/' + path + '/variables.css', import.meta.url)
    const css = readFileSync(file, 'utf8')
    assert.match(css, /@import ['"]@kamin\/bridge-ui\/design.css['"]/)
    for (const [, key] of tokens().matchAll(/  (--[\w-]+):/g)) assert.ok(!css.includes(key + ':'), key)
  }
})

test('chat marks use the stored colour and its generated light tone on the same tile', () => {
  const read = name => readFileSync(new URL(
    '../../extensions/claude-bridge/webview/src/browser/shell/ChatMark.' + name, import.meta.url), 'utf8')
  const css = read('module.css')
  const emitted = tokens()
  const pairs = [...emitted.matchAll(/\[data-theme="light"\] \[data-chat-tone="([a-f0-9]{6})"\] \{ --chat-tone: (#[a-f0-9]{6}); \}/g)]
  assert.equal(pairs.length, 8)
  assert.equal(new Set(pairs.map(pair => pair[2])).size, pairs.length)
  assert.equal(pairs.find(pair => pair[1] === 'fab387')?.[2], '#fe640b')
  assert.match(read('tsx'), /data-chat-tone=/)
  assert.equal(css.split('var(--chat-tone, var(--chat-color))').length - 1, 2)
  for (const name of ['ink-light', 'ink-dark', 'ground-light', 'ground-dark', 'shade-dark', 'tile-radius', 'tile']) {
    assert.ok(css.includes('var(--chat-' + name + ')') && emitted.includes('--chat-' + name + ':'))
  }
})

test('new hand-built controls, literal colours and durations are detected', () => {
  assert.deepEqual(violations('demo.tsx', '<button style="color:#fff; transition:opacity .2s">')
    .map(v => v.kind), ['colour', 'duration', 'control'])
  assert.equal(violations('demo.rs', 'div().on_click(f).bg(rgb(0x123456)); Duration::from_millis(25)').length, 3)
  assert.equal(violations('demo.css', '/* #fff */ a { transition: var(--transition-fast) }').length, 0)
  assert.deepEqual(violations('demo.tsx', '<Strip items=\'[role="tab"]\' /><span role="tab" />')
    .map(v => v.value), ['role="tab"'])
  assert.deepEqual(violations('demo.ts', "const attrs = { role: 'switch' }").map(v => v.kind), ['control'])
  assert.deepEqual(violations('demo.tsx', '<div role={"checkbox"} />').map(v => v.kind), ['control'])
  const allowed = JSON.parse(readFileSync(new URL('design-debt.json', import.meta.url), 'utf8'))
  const errors = []
  const found = audit()
  assert.deepEqual(prune(allowed, debt(found)), allowed,
    'A place of this list is gone and could be taken again: node scripts/ci/design-audit.mjs --prune')
  for (const [path, rows] of Object.entries(found)) {
    const split = path.lastIndexOf('/')
    const counts = allowed[path.slice(0, split)]?.[path.slice(split + 1)] ?? {}
    for (const { kind, value, line } of rows) {
      const key = kind + ' ' + value
      if (!(counts[key]-- > 0)) errors.push(path + ':' + line + ' ' + key)
    }
  }
  assert.deepEqual(errors, [])
})

test('the list of debts only gets shorter', () => {
  const allowed = { ui: { 'a.rs': { x: 3, y: 1 }, 'b.rs': { x: 1 } }, old: { 'c.rs': { x: 1 } } }
  assert.deepEqual(prune(allowed, { ui: { 'a.rs': { x: 5, z: 2 }, 'd.rs': { x: 1 } } }), { ui: { 'a.rs': { x: 3 } } })
})

test('an element that only the mouse can press is detected', () => {
  const values = source => violations('demo.tsx', source).map(({ value, line }) => [value, line])
  assert.deepEqual(values('<div>\n  <span class={a > b ? "x" : "y"}\n    onClick={() => open()}>Name</span>\n</div>'), [['mouse-only span', 2]])
  assert.deepEqual(values('<li onClick={pick} onKeyDown={key} /><Row onClick={pick} /><div title="a > b"><Button onClick={go} /></div>'), [])
  assert.equal(violations('crates/shell/src/state/a.rs', 'Duration::from_secs(5)').length, 0)
})

test('each page palette binds the same native colours exactly once', () => {
  const page = readFileSync(new URL('../../crates/shell/src/ui/webview_theme/page.rs', import.meta.url), 'utf8')
  const supplied = Array.from(page.matchAll(/^\s*\("([\w-]+)",/gm), match => match[1]).sort()
  assert.ok(supplied.includes('switch-thumb'))
  for (const theme of ['dark', 'light']) {
    const sheet = readFileSync(new URL('../../extensions/claude-bridge/webview/src/theme/' + theme + '-theme.css', import.meta.url), 'utf8')
    const required = Array.from(sheet.matchAll(/var\(--kamin-([\w-]+),/g), match => match[1]).sort()
    assert.deepEqual(required, supplied, theme)
  }
})

test('a dialog separates fields from the sheet and focuses their existing border', () => {
  const css = path => readFileSync(new URL('../../extensions/claude-bridge/' + path, import.meta.url), 'utf8')
  const field = css('packages/ui/Field.module.css')
  const modal = css('packages/ui/Modal.module.css')
  const focus = field.match(/\.input:focus\s*\{([^}]+)\}/)[1]
  assert.match(focus, /outline: none;/)
  assert.match(focus, /border-color: var\(--accent-primary, var\(--border-focus\)\);/)
  assert.doesNotMatch(field, /\.input:focus-visible\s*\{[^}]*outline:\s*\d/)
  assert.match(modal, /background: var\(--dialog-ground, var\(--bg-sidebar, var\(--bg-secondary\)\)\);/)
  const embedded = css('webview/src/theme/kamin-bridge.css')
  assert.match(embedded, /--dialog-ground: color-mix\(in srgb, var\(--kamin-page-ground\), rgb\(var\(--panel-ink\)\) \d+%\);/)
  const server = css('server/src/ui/src/assets/styles/variables.css')
  for (const [index, mode] of ['dark', 'light'].entries()) {
    const page = css('webview/src/theme/' + mode + '-theme.css')
    const fallback = name => page.match(new RegExp(name + ': var\\([^,]+, (#[0-9a-f]+)\\)'))[1]
    const admin = name => [...server.matchAll(new RegExp(name + ': (#[0-9a-f]+);', 'g'))][index][1]
    assert.equal(fallback('--bg-sidebar'), admin('--bg-secondary'))
    assert.equal(fallback('--bg-raised'), admin('--bg-input'))
    assert.notEqual(fallback('--bg-sidebar'), fallback('--bg-raised'))
  }
})

test('system light computes the gate border locally before the renderer starts', () => {
  const theme = name => readFileSync(new URL(
    '../../extensions/claude-bridge/webview/src/theme/' + name + '.css', import.meta.url), 'utf8')
  const gate = ':root:not([data-theme]) [data-system-light]'
  const rule = (file, property) => {
    const css = theme(file).replace(/@import[^;]+;/g, '').replace(/\/\*[^]*?\*\//g, '')
    return css.split('}').find(block => block.includes(property + ':')).split('{')[0]
      .split(',').map(selector => selector.trim())
  }
  assert.ok(rule('light-theme', '--text-primary').includes(gate))
  assert.deepEqual(rule('variables', '--control-border'), [':root', gate])
})

test('pressing a page action does not resize its text or replace its theme colours', () => {
  const css = file => readFileSync(new URL('../../extensions/claude-bridge/' + file, import.meta.url), 'utf8')
  const buttons = css('packages/ui/Button.module.css')
  const common = css('packages/ui/controls.css')
  assert.doesNotMatch(buttons, /\b(?:transform|scale)\s*:/)
  assert.match(common, /--pill-hover: color-mix\(in srgb, var\(--pill\) 86%, var\(--bg-primary\)\)/)
  // The thumb already acknowledges the press. Keep the row text fully opaque.
  assert.match(common, /:not\([^)]*\[role="switch"\][^)]*\)[^{]*:active\s*\{[^}]*opacity:/)
  assert.doesNotMatch(common, /:focus-visible[^{]*\.ade-track\s*\{[^}]*outline:/)
  assert.match(common, /--press-release: var\(--motion-fade\)/)
  assert.match(buttons, /\.secondary\s*\{[^}]*var\(--bg-raised, var\(--bg-tertiary\)\)/)
  for (const dir of ['webview/src/theme', 'server/src/ui/src/assets/styles']) {
    const palette = css(dir + '/variables.css')
    assert.match(palette, /@import ['"]@kamin\/bridge-ui\/controls.css['"]/)
    assert.doesNotMatch(palette, /--pill-hover\s*:/)
  }
})

test('an unsaved dashboard field returns its single border to focus', () => {
  const read = name => readFileSync(new URL('../../extensions/claude-bridge/' + name, import.meta.url), 'utf8')
  assert.match(read('packages/ui/Field.module.css'), /\.input\[data-dirty\]:not\(:focus\)\s*\{\s*border-color:/)
  assert.doesNotMatch(read('server/src/ui/src/components/config/CompactConfig.module.css'), /border-color:[^;]*!important/)
})

test('DOM actions and the sign-in page are subject to the same guard as JSX', () => {
  const source = "document.createElement(\n 'button').setAttribute('role', 'menuitem')"
  assert.deepEqual(violations('action.ts', source).map(({ value, line }) => [value, line]),
    [['DOM button', 1], ['DOM role=menuitem', 2]])
  assert.equal(violations('action.ts', "document.createElement('div')").length, 0)
  assert.equal(violations('action.ts', "page.createElement('input')").length, 1)
  assert.equal(violations('gate.html', '<button>Sign in</button>').length, 1)
})

test('selected and hovered tabs cannot paint a second ground over Strip', () => {
  for (const rule of ['.tab.selected', '.tool-chip:hover', '.segment[aria-pressed="true"]', '.filterActive']) {
    assert.equal(violations('demo.css', rule + ' { color: inherit; background: var(--bg-surface); }')[0]?.value, 'self-painted strip')
  }
  for (const rule of ['.tab > button:hover { background: var(--bg-raised); }',
    '.pill:hover { background: transparent; }', '.tab.selected { color: var(--text-primary); }']) {
    assert.deepEqual(violations('demo.css', rule), [])
  }
})
