import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rules = new Set(['no-empty', '@typescript-eslint/no-explicit-any', '@typescript-eslint/no-unused-vars'])
const baselinePath = 'extensions/claude-bridge/server/eslint-suppressions.json'

export function checkBaseline(current, previous) {
  const errors = []
  for (const [file, entries] of Object.entries(current)) {
    for (const [rule, entry] of Object.entries(entries)) {
      if (!rules.has(rule) || !Number.isSafeInteger(entry.count) || entry.count <= 0) {
        errors.push(`${file}: invalid suppression for ${rule}`)
      } else if (previous !== null && entry.count > (previous[file]?.[rule]?.count ?? 0)) {
        errors.push(`${file}: ${rule} grew from ${previous[file]?.[rule]?.count ?? 0} to ${entry.count}`)
      }
    }
  }
  return errors
}

function main() {
  const cwd = fileURLToPath(new URL('..', import.meta.url))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const base = git('merge-base', 'HEAD', 'origin/main')
  const exists = git('ls-tree', '--full-tree', '--name-only', base, '--', baselinePath)
  // The first adoption seeds the baseline; subsequent changes may only remove debt.
  const previous = exists ? JSON.parse(git('show', `${base}:${baselinePath}`)) : null
  const current = JSON.parse(readFileSync(new URL('../eslint-suppressions.json', import.meta.url), 'utf8'))
  const errors = checkBaseline(current, previous)
  if (errors.length) throw new Error(`ESLint baseline may only shrink:\n${errors.join('\n')}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main()
}
