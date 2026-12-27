#!/usr/bin/env node
// Build and pack the embedding packages attached to every GitHub Release:
//   kaminide-bridge-workspace-host-<version>.tgz  (@kaminide/bridge-workspace-host)
//   kaminide-bridge-browser-client-<version>.tgz  (@kaminide/bridge-browser-client)
//   kaminide-bridge-client-<version>.tgz          (@kamin/bridge-client, its contract bundled)
// <version> is the Bridge server version of the checkout, so asset names are
// stable per release. Dependencies of the root, extension, workspace and
// browser-client packages must already be installed (npm ci). The client SDK's
// pack script also installs its tarball into a clean project offline and checks
// it there before it is attached.
//   node scripts/release/pack-embedding.mjs --out <directory>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const index = process.argv.indexOf('--out')
if (index < 0 || !process.argv[index + 1]) throw new Error('Usage: pack-embedding.mjs --out <directory>')
const out = path.resolve(process.argv[index + 1])
fs.mkdirSync(out, { recursive: true })
const version = JSON.parse(fs.readFileSync(path.join(root, 'extensions/claude-bridge/server/package.json'), 'utf8')).version

const packages = [
  { directory: 'extensions/claude-bridge/workspace', build: true, pack: 'pack-headless.mjs', asset: `kaminide-bridge-workspace-host-${version}.tgz` },
  { directory: 'extensions/claude-bridge/packages/browser-client', build: true, pack: 'pack.mjs', asset: `kaminide-bridge-browser-client-${version}.tgz` },
  // Its pack script builds, stages, packs and checks in a scratch folder of
  // its own, and names the tarball in its last JSON line.
  { directory: 'extensions/claude-bridge/packages/client', pack: 'scripts/pack.mjs', scratch: true, asset: `kaminide-bridge-client-${version}.tgz` },
]
for (const item of packages) {
  const cwd = path.join(root, item.directory)
  if (item.build) execFileSync(process.execPath, ['build.mjs'], { cwd, stdio: 'inherit' })
  const scratch = item.scratch ? fs.mkdtempSync(path.join(out, '.pack-')) : out
  const args = [item.pack, '--version', version, '--out', scratch]
  if (item.scratch) args.push('--browser-client', path.join(out, `kaminide-bridge-browser-client-${version}.tgz`))
  const lines = execFileSync(process.execPath, args, { cwd, encoding: 'utf8' }).trim().split('\n')
  let printed = lines.at(-1)
  if (item.scratch) {
    const packed = JSON.parse(printed).tarball
    printed = path.join(out, path.basename(packed))
    fs.copyFileSync(packed, printed)
    fs.rmSync(scratch, { recursive: true, force: true })
  }
  if (path.basename(printed) !== item.asset || !fs.statSync(printed).size) throw new Error(`Unexpected package ${printed}`)
  process.stdout.write(`${printed}\n`)
}
