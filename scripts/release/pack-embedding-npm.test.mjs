import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { npmCli, runNpm } from '../../extensions/claude-bridge/packages/pack-npm.mjs'

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bridge npm '))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function stub(dir) {
  const cli = path.join(dir, 'node_modules/npm/bin/npm-cli.js')
  mkdirSync(path.dirname(cli), { recursive: true })
  writeFileSync(cli, 'console.log(JSON.stringify(process.argv.slice(2)))')
  return cli
}

test('the invoking npm takes precedence over adjacent and separate installations', t => {
  const dir = fixture(t)
  const node = path.join(dir, 'bin/node')
  const explicit = stub(path.join(dir, 'explicit'))
  const adjacent = stub(path.join(dir, 'lib'))
  const prefix = path.join(dir, 'separate')
  const separate = stub(prefix)
  assert.equal(npmCli({ npm_execpath: explicit, PATH: prefix }, node), explicit)
  assert.equal(npmCli({ npm_execpath: process.execPath, PATH: prefix }, node), adjacent)
  const standalone = path.join(dir, 'standalone/bin/node')
  assert.equal(npmCli({ Path: prefix }, standalone), separate)
  assert.equal(npmCli({ PATH: ['', '.', prefix].join(path.delimiter) }, standalone), separate)
})

test('npm receives the exact SDK output directory as one argument without a shell', t => {
  const dir = fixture(t)
  const args = ['pack', '--pack-destination', path.join(dir, 'SDK & clients (release)')]
  const env = { ...process.env, npm_execpath: stub(dir) }
  assert.deepEqual(JSON.parse(runNpm(args, { env, cwd: dir, encoding: 'utf8' })), args)
})
