// Part of npm run test:ci. A new control, colour or time needs a shared implementation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { target, tokens } from './design-tokens.mjs'
import { audit, violations } from './design-audit.mjs'

test('Bridge and KaminADE use the same control metrics and motion tokens', () => {
  assert.equal(readFileSync(target, 'utf8').replaceAll('\r', ''), tokens())
  for (const path of ['webview/src/theme', 'server/src/ui/src/assets/styles']) {
    const file = new URL('../../extensions/claude-bridge/' + path + '/variables.css', import.meta.url)
    const css = readFileSync(file, 'utf8')
    assert.match(css, /@import ['"]@kamin\/bridge-ui\/design.css['"]/)
    for (const [, key] of tokens().matchAll(/  (--[\w-]+):/g)) assert.ok(!css.includes(key + ':'), key)
  }
})

test('new hand-built controls, literal colours and durations are detected', () => {
  assert.deepEqual(violations('demo.tsx', '<button style="color:#fff; transition:opacity .2s">')
    .map(v => v.kind), ['colour', 'duration', 'control'])
  assert.equal(violations('demo.rs', 'div().on_click(f).bg(rgb(0x123456)); Duration::from_millis(25)').length, 3)
  assert.equal(violations('demo.css', '/* #fff */ a { transition: var(--transition-fast) }').length, 0)
  assert.deepEqual(violations('demo.tsx', '<Strip items=\'[role="tab"]\' /><span role="tab" />')
    .map(v => v.value), ['role="tab"'])
  const allowed = JSON.parse(readFileSync(new URL('design-debt.json', import.meta.url), 'utf8'))
  const errors = []
  for (const [path, rows] of Object.entries(audit())) {
    const split = path.lastIndexOf('/')
    const counts = allowed[path.slice(0, split)]?.[path.slice(split + 1)] ?? {}
    for (const { kind, value, line } of rows) {
      const key = kind + ' ' + value
      if (!(counts[key]-- > 0)) errors.push(path + ':' + line + ' ' + key)
    }
  }
  assert.deepEqual(errors, [])
})
