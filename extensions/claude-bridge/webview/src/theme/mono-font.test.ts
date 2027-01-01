import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const SRC = path.join(import.meta.dirname, '..')
const read = (file: string): string => readFileSync(path.join(SRC, file), 'utf8')

it('draws code without a style of its own in the one font of code', () => {
  expect(read('theme/global.css')).toMatch(/^code, pre, samp \{ font-family: var\(--font-mono\); \}$/m)
})

it('names that font in one place only', () => {
  const named = globSync('**/*.{css,tsx}', { cwd: SRC }).map(file => file.replaceAll('\\', '/'))
    .filter(file => !file.includes('.test.') && /font(-family)?:[^;}"']*\b(monospace|Consolas|JetBrains)/.test(read(file)))
  expect(named).toEqual([])
})
