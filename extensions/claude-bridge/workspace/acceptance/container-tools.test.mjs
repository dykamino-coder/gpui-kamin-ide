// Run inside the built workspace image with WORKSPACE_CONTAINER_SMOKE=1.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { spawn, spawnSync } from 'node:child_process'
import test from 'node:test'

const skip = process.env.WORKSPACE_CONTAINER_SMOKE !== '1'

test('container runs the pinned Node and ripgrep releases', { skip }, () => {
  assert.equal(process.versions.node, '26.15.0')
  const version = spawnSync('rg', ['--version'], { encoding: 'utf8' })
  assert.equal(version.status, 0)
  assert.match(version.stdout, /^ripgrep 15\.2\.0\b/)
})

test('the shipped search worker serves Grep and Glob over one pipe', { skip, timeout: 5000 }, async () => {
  assert.equal(process.env.KAMIN_SEARCH_PATH, '/usr/local/bin/kamin-search')
  const cwd = mkdtempSync(join(tmpdir(), 'workspace-search-'))
  const file = join(cwd, 'source.ts')
  const child = spawn(process.env.KAMIN_SEARCH_PATH, [], { cwd, timeout: 4000 })
  try {
    writeFileSync(file, 'TRACKER_NOT_LOADED\n')
    const exited = once(child, 'exit')
    const args = [['--files-with-matches', '-e', 'TRACKER_NOT_LOADED'], ['--files']]
    for (const [id, flags] of args.entries()) {
      child.stdin.write(JSON.stringify({ id, cwd, args: [...flags, '--', cwd] }) + '\n')
    }
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const ids = new Set()
    for (const _ of args) {
      const header = JSON.parse((await lines.next()).value)
      assert.equal(header.code, 0)
      assert.equal(header.stdoutLen, Buffer.byteLength(file) + 1)
      assert.equal((await lines.next()).value, file)
      ids.add(header.id)
    }
    child.stdin.end()
    assert.deepEqual(ids, new Set([0, 1]))
    assert.equal((await exited)[0], 0)
  } finally {
    child.kill()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('newest-first Grep returns complete bounded paths, including a newline inside a filename', { skip, timeout: 5000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'workspace-newest-'))
  const child = spawn(process.env.KAMIN_SEARCH_PATH, [], { cwd, timeout: 4000 })
  try {
    const names = ['a.ts', 'я.ts', 'last\nentry.ts'].map(name => join(cwd, name))
    for (const [i, file] of names.entries()) {
      writeFileSync(file, 'TRACKER_NOT_LOADED\n')
      utimesSync(file, 1700000000, 1700000000 + i)
    }
    const exited = once(child, 'exit')
    const expected = Buffer.from(names.slice(1).reverse().join('\0') + '\0')
    const args = ['-l', '-e', 'TRACKER_NOT_LOADED', '--', cwd]
    child.stdin.write(JSON.stringify({ id: 1, cwd, args, newest: 2, maxBytes: expected.length }) + '\n')
    let data = Buffer.alloc(0)
    for await (const chunk of child.stdout) {
      data = Buffer.concat([data, chunk])
      const lf = data.indexOf(10)
      if (lf < 0) continue
      const header = JSON.parse(data.subarray(0, lf).toString())
      assert.equal(header.code, 0)
      assert.equal(header.newest, 2)
      assert.equal(header.truncated, false)
      assert.equal(header.stdoutLen, expected.length)
      if (data.length >= lf + 1 + header.stdoutLen) child.stdin.end()
    }
    assert.deepEqual(data.subarray(data.indexOf(10) + 1), expected)
    assert.equal((await exited)[0], 0)
  } finally {
    child.kill()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Grep excludes no lines when its pattern file is empty', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-rg-'))
  try {
    const patterns = join(dir, 'patterns')
    const input = join(dir, 'input.txt')
    writeFileSync(patterns, '')
    writeFileSync(input, 'first\nsecond\n')
    const result = spawnSync('rg', ['--no-config', '-v', '-f', patterns, input], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'first\nsecond\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Grep supports PCRE2 and Unicode in the shipped binary', { skip }, () => {
  const result = spawnSync('rg', ['--no-config', '--pcre2', '(?<=модель )GPT'], {
    input: 'модель GPT\nClaude\n', encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'модель GPT\n')
})
