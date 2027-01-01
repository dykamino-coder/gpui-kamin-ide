// The pages show an icon by its class name, and a name the font does not have
// shows nothing at all: every name the sources write must have a drawing.
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const bridge = resolve(__dirname, '../../..')
const NOT_ICONS = new Set(['fa-solid', 'fa-regular', 'fa-brands', 'fa-spin', 'fa-pulse', 'fa-animation-timing'])

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return ['node_modules', 'dist', 'test', 'icons'].includes(entry.name) ? [] : sources(path)
    return /\.(tsx?|css|html)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : []
  })
}

it('draws every icon the pages name', () => {
  const css = readFileSync(join(bridge, 'packages/ui/icons/icons.css'), 'utf8')
  const drawn = new Set([...css.matchAll(/\.(fa-[a-z0-9-]+)::before/g)].map((match) => match[1]!))
  expect(drawn.size).toBeGreaterThan(100)
  const missing = ['webview/src', 'server/src', 'workspace/src', 'packages']
    .flatMap((folder) => sources(join(bridge, folder)))
    .flatMap((path) =>
      // `fa-caret-${…}` is a stem: some drawn name must start with it.
      [...readFileSync(path, 'utf8').matchAll(/(?<![\w-])fa-[a-z][a-z0-9-]*/g)]
        .map((match) => match[0])
        .filter((name) => !NOT_ICONS.has(name) && !drawn.has(name))
        .filter((name) => !name.endsWith('-') || ![...drawn].some((known) => known.startsWith(name)))
        .map((name) => `${name} in ${path.slice(bridge.length + 1)}`),
    )
  expect(missing).toEqual([])
})