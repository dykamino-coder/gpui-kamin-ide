import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readMatrix } from './capability-matrix.js'

// No CI job builds workspace/Dockerfile, so a new cross-package import from the
// bundled sources silently breaks the documented image build. Every relative
// import that leaves a copied source tree must land inside another COPY source
// of the build stage.
const workspaceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(workspaceDir, '../../..')
const dockerfile = readFileSync(path.join(workspaceDir, 'Dockerfile'), 'utf8')

function buildStageCopySources(): string[] {
  const buildStage = dockerfile.split(/^FROM /m).find((stage) => /\bAS build\b/i.test(stage.split('\n')[0]))
  assert.ok(buildStage, 'Dockerfile has a build stage')
  return [...buildStage.matchAll(/^COPY (?!--from)(?:--\S+ )*(\S+) \S+$/gm)].map((m) => path.posix.normalize(m[1]))
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(full)
  }
  return out
}

test('workspace Dockerfile build stage copies every directory the bundled sources import', () => {
  const sources = buildStageCopySources()
  const covered = (rel: string) => sources.some((src) => src === rel || src === rel + '.ts' || (src.endsWith('/') && `${rel}/`.startsWith(src)))
  const bundled = [
    'webview/src', 'webview/shared', 'browser-client/src', 'workspace/src', 'extension/src',
    'server/src/shared', 'server/src/ui/src/lib/terminal-console', 'packages',
  ]
    .map((dir) => `extensions/claude-bridge/${dir}`)
  for (const dir of bundled) assert.ok(covered(`${dir}/`), `${dir} is copied`)
  const missing = new Set<string>()
  for (const dir of bundled) {
    for (const file of sourceFiles(path.join(repoRoot, dir))) {
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/(?:from|import\()\s*['"](\.\.?\/[^'"]+)['"]/g)) {
        const target = path.relative(repoRoot, path.resolve(path.dirname(file), m[1])).split(path.sep).join('/')
        if (!covered(target)) missing.add(`${path.relative(repoRoot, file).split(path.sep).join('/')} -> ${target}`)
      }
    }
  }
  assert.deepEqual([...missing], [])
})

test('bundled sources are included in both Podman context and Linux browser fixtures', () => {
  const rules = readFileSync(path.join(workspaceDir, 'containerignore'), 'utf8').split(/\r?\n/)
  const fixtureRoots: string[] = JSON.parse(readFileSync(path.join(workspaceDir, 'acceptance/container-sources.json'), 'utf8'))
  for (const source of buildStageCopySources()) {
    if (!source.endsWith('/') && !source.endsWith('.ts')) continue
    const root = source.replace(/\/$/, '')
    const rule = source.endsWith('/') ? root + '/**' : root
    assert.ok(rules.includes('!' + rule), root + ' must be in the build context')
    assert.ok(fixtureRoots.includes(root), root + ' must reach the browser runner')
  }
})

test('Linux fixture includes package metadata, advertised tools and browser capability evidence', () => {
  const roots: string[] = JSON.parse(readFileSync(path.join(workspaceDir, 'acceptance/container-sources.json'), 'utf8'))
  const matrix = readMatrix()
  const files = new Set([
    'server/package.json',
    'server/src/core/pty/mcp-tools-defs.ts',
    'server/src/core/pty/shell-contract.ts',
    'server/src/shared/shell-limits.ts',
  ])
  for (const row of matrix.rows) if (row.evidence) files.add(row.evidence)
  for (const item of [...Object.values(matrix.providers), ...Object.values(matrix.requirements)]) {
    if (item.file) files.add(item.file)
    if (item.test) files.add(item.test)
  }
  for (const file of files) {
    const source = 'extensions/claude-bridge/' + file
    assert.ok(roots.some(root => source === root || source.startsWith(root + '/')), 'Missing fixture input ' + source)
  }
})
