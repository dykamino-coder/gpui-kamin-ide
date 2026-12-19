#!/usr/bin/env node
// Size budget of the three embedding libraries a release attaches.
//   node scripts/release/library-budget.mjs --tarballs <dir> [--write]
// <dir> is the output of pack-embedding.mjs from this checkout. For each
// tarball the check compares two numbers with scripts/release/library-budget.json:
// the packed size and the gzip size of its JavaScript. Either one over its limit
// fails. The failure lists the source modules that grew against the sizes
// recorded with the budget, largest growth first. Module sizes come from the
// builds' metafiles (workspace/dist/headless.modules.json,
// packages/browser-client/dist/modules.json) and, for the client, from the
// compiled files in its tarball.
// `--write` records the current sizes as the new budget: commit it with the
// reason for the growth.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BUDGET = path.join(root, 'scripts/release/library-budget.json')
const bridge = path.join(root, 'extensions/claude-bridge')
const LIBRARIES = {
  'workspace-host': { modules: () => readModules(path.join(bridge, 'workspace/dist/headless.modules.json')) },
  'browser-client': { modules: () => readModules(path.join(bridge, 'packages/browser-client/dist/modules.json')) },
  client: { modules: (unpacked) => compiledFiles(unpacked) },
}
const JS = /\.(c|m)?js$/

function readModules(file) {
  if (!fs.existsSync(file)) throw new Error(`${path.relative(root, file)} is missing; build the package first`)
  // Keys as the repository names them: no ../ prefixes of the build's working directory.
  return Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8'))).map(([key, bytes]) => [key.replace(/(^|: )(\.\.\/)+/, '$1'), bytes]))
}

function files(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? files(full, base) : [path.relative(base, full).split(path.sep).join('/')]
  })
}

function compiledFiles(unpacked) {
  return Object.fromEntries(files(unpacked).filter((file) => JS.test(file)).map((file) => [file, fs.statSync(path.join(unpacked, file)).size]))
}

function measure(dir) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-library-budget-'))
  try {
    const result = {}
    for (const [id, library] of Object.entries(LIBRARIES)) {
      const name = fs.readdirSync(dir).find((file) => file.startsWith(`kaminide-bridge-${id}-`) && file.endsWith('.tgz'))
      if (!name) throw new Error(`kaminide-bridge-${id}-<version>.tgz is missing in ${dir}`)
      const tarball = path.join(dir, name)
      const unpacked = path.join(scratch, id)
      fs.mkdirSync(unpacked)
      execFileSync('tar', ['-xzf', tarball, '-C', unpacked])
      const content = path.join(unpacked, 'package')
      const js = files(content).filter((file) => JS.test(file))
      result[id] = {
        packed: fs.statSync(tarball).size,
        jsGzip: js.reduce((sum, file) => sum + gzipSync(fs.readFileSync(path.join(content, file)), { level: 9 }).length, 0),
        modules: library.modules(content),
      }
    }
    return result
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`

function growth(now, was) {
  return Object.entries(now)
    .map(([module, bytes]) => [module, bytes - (was[module] ?? 0), was[module] === undefined])
    .filter(([, delta]) => delta > 0)
    .sort((a, b) => b[1] - a[1])
}

function main(argv) {
  const index = argv.indexOf('--tarballs')
  if (index < 0 || !argv[index + 1]) throw new Error('Usage: library-budget.mjs --tarballs <dir> [--write]')
  const current = measure(path.resolve(argv[index + 1]))
  if (argv.includes('--write')) {
    const budget = Object.fromEntries(Object.entries(current).map(([id, m]) => [id, {
      // Rounded up to the next KiB: the same sources packed on another platform
      // may differ by a few bytes; a real growth crosses the line.
      packed: Math.ceil(m.packed / 1024) * 1024,
      jsGzip: Math.ceil(m.jsGzip / 1024) * 1024,
      modules: Object.fromEntries(Object.entries(m.modules).sort()),
    }]))
    fs.writeFileSync(BUDGET, `${JSON.stringify(budget, null, 1)}\n`)
    console.log(`WROTE ${path.relative(root, BUDGET)}`)
    return 0
  }
  const budget = JSON.parse(fs.readFileSync(BUDGET, 'utf8'))
  let failed = false
  for (const [id, m] of Object.entries(current)) {
    const limit = budget[id]
    if (!limit) throw new Error(`${id} has no budget; run with --write`)
    const over = [['packed', m.packed, limit.packed], ['JS gzip', m.jsGzip, limit.jsGzip]].filter(([, value, max]) => value > max)
    console.log(`${id}: packed ${kib(m.packed)} of ${kib(limit.packed)}, JS gzip ${kib(m.jsGzip)} of ${kib(limit.jsGzip)}`)
    if (!over.length) continue
    failed = true
    for (const [label, value, max] of over) console.log(`OVER ${id} ${label}: ${kib(value)} > ${kib(max)} (+${value - max} bytes)`)
    for (const [module, delta, added] of growth(m.modules, limit.modules ?? {}).slice(0, 10)) {
      console.log(`  ${added ? 'NEW' : 'GREW'} ${module}: +${delta} bytes`)
    }
  }
  if (failed) {
    console.log('ERROR a release library grew past its budget. Remove the growth, or record the new size with '
      + '`node scripts/release/library-budget.mjs --tarballs <dir> --write` and say why in the pull request.')
    return 1
  }
  return 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error(`ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 2
}
