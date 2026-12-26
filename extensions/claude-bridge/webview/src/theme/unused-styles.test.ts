// A style whose class no source names is dead: a component went and its rules
// stayed. The unused-code check does not read CSS, so this one does.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const bridge = path.resolve(import.meta.dirname, '../../..')
const roots = ['webview/src', 'server/src/ui/src', 'packages', 'workspace/src']
const SKIP = new Set(['node_modules', 'dist', 'test'])

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : filesUnder(full)
    return /\.(tsx?|css|html|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : []
  })
}

const files = new Map(roots.flatMap((root) => filesUnder(path.join(bridge, root)))
  .map((file) => [file, readFileSync(file, 'utf8')] as const))
const sources = [...files].filter(([file]) => !file.endsWith('.css'))
/** Classes other rules take over, and those of the terminal library. */
const composed = new Set([...files].flatMap(([file, text]) => file.endsWith('.css')
  ? [...text.matchAll(/composes:\s*([\w -]+?)(?: from|;)/g)].flatMap((match) => match[1]!.split(/\s+/)) : []))
const THEIRS = /^(xterm|hljs|slider$|scrollbar$|fa-)/

/** Class names of the selectors, without those only excluded or looked for. */
function classesOf(css: string): Set<string> {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"|url\([^)]*\)/g, '')
  const selectors = [...plain.matchAll(/([^{};]+)\{/g)].map((match) => match[1]!)
    .filter((selector) => !selector.trim().startsWith('@'))
    .map((selector) => selector.replace(/:(not|is|where|has|global)\([^)]*\)/g, ''))
  return new Set(selectors.flatMap((selector) => [...selector.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((match) => match[1]!)))
}

it('styles only what a source names', () => {
  const dead: string[] = []
  for (const [file, css] of files) {
    if (!file.endsWith('.css')) continue
    const module = file.endsWith('.module.css')
    const users = module ? sources.filter(([, text]) => text.includes(path.basename(file))) : sources
    const name = path.relative(bridge, file).replaceAll(path.sep, '/')
    if (module && !users.length) {
      dead.push(`${name}: imported nowhere`)
      continue
    }
    const text = users.map(([, source]) => source).join('\n')
    // `styles[name]` and `tile-${kind}` name classes at run time.
    if (module && /styles\[(?!['"`])/.test(text)) continue
    const words = new Set(text.match(/[\w-]+/g))
    const starts = [...text.matchAll(/([A-Za-z][\w-]*[-_])(?:\$\{|['"`]\s*\+)/g)].map((match) => match[1]!)
    const ends = [...text.matchAll(/\$\{[^}]*\}([-_][\w-]+)/g)].map((match) => match[1]!)
    for (const className of classesOf(css)) {
      if (words.has(className) || composed.has(className) || THEIRS.test(className)) continue
      if (starts.some((start) => className.startsWith(start)) || ends.some((end) => className.endsWith(end))) continue
      dead.push(`${name}: .${className}`)
    }
  }
  expect(dead).toEqual([])
})
