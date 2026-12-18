import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const entrypoint = fileURLToPath(new URL('../../../docker-entrypoint.sh', import.meta.url))

describe.skipIf(process.platform === 'win32')('image-owned CLI installations', () => {
  for (const installation of ['writable', 'symlinked', 'mounted', 'read-only']) {
    it(`excludes ${installation} account launchers for all engines and preserves data across starts`, () => {
      const tmp = testDirectorySync(path.join(os.tmpdir(), 'bridge-cli-installations-'))
      try {
        const home = path.join(tmp, 'home')
        const image = path.join(tmp, 'image-bin')
        fs.mkdirSync(image, { recursive: true })
        fs.symlinkSync(process.execPath, path.join(image, 'node'))
        const roots = ['.claude', '.codex', '.antigravity'].map((name) => path.join(home, name))
        const legacy = roots.flatMap((root) =>
          ['bin', '.local/bin', 'node_modules/.bin', '.antigravity/bin'].map((bin) => path.join(root, bin)),
        )
        legacy.push(path.join(home, '.local/bin'), path.join(home, '.claude/local/node_modules/.bin'))
        for (const root of roots) {
          fs.mkdirSync(root, { recursive: true })
          fs.writeFileSync(path.join(root, 'account-and-history.json'), 'preserve-me')
        }
        if (installation === 'symlinked') {
          for (const [index, directory] of legacy.entries()) {
            const external = path.join(tmp, `external-${index}`)
            fs.mkdirSync(external)
            fs.mkdirSync(path.dirname(directory), { recursive: true })
            fs.symlinkSync(external, directory)
          }
        }
        for (const name of ['claude', 'codex', 'agy']) {
          fs.writeFileSync(path.join(image, name), '#!/bin/sh\necho image-pin\n', { mode: 0o755 })
          for (const directory of legacy) {
            fs.mkdirSync(directory, { recursive: true })
            fs.writeFileSync(path.join(directory, name), '#!/bin/sh\necho stale-volume\n', { mode: 0o755 })
          }
        }
        const env = {
          ...process.env,
          HOME: home,
          BRIDGE_CODEX_HOME: roots[1],
          BRIDGE_ANTIGRAVITY_HOME: roots[2],
          PATH: [...legacy, image, '/usr/bin', '/bin'].join(':'),
        }
        if (installation === 'read-only' || installation === 'mounted') {
          // Fault injection is independent of the test runner's uid (CI may be
          // root); the runtime acceptance also uses an actual read-only mount.
          const preload = path.join(tmp, 'read-only.cjs')
          fs.writeFileSync(
            preload,
            installation === 'read-only'
              ? `const fs = require('node:fs');
          fs.unlinkSync = () => { throw Object.assign(new Error('read-only filesystem'), { code: 'EROFS' }); };`
              : `const fs = require('node:fs'); const read = fs.readFileSync;
          fs.readFileSync = (p, ...args) => p === '/proc/self/mountinfo' ? ${JSON.stringify(legacy.map((dir) => `1 0 0:1 / ${dir} rw - tmpfs tmpfs rw`).join('\n'))} : read(p, ...args);`,
          )
          Object.assign(env, { NODE_OPTIONS: `--require=${preload}` })
        }
        for (let start = 0; start < 2; start++) {
          const output = execFileSync(
            '/bin/bash',
            [
              entrypoint,
              '/bin/bash',
              '-c',
              'echo "warnings=$BRIDGE_CLI_INSTALLATION_WARNINGS"; for cli in claude codex agy; do which -a "$cli"; "$cli" --version; done',
            ],
            { env, encoding: 'utf8' },
          )
          for (const name of ['claude', 'codex', 'agy']) {
            expect(output.split('\n').filter((line) => line.startsWith('/') && line.endsWith('/' + name))).toEqual([
              path.join(image, name),
            ])
            for (const directory of legacy)
              expect(fs.existsSync(path.join(directory, name))).toBe(installation !== 'writable')
          }
          expect(output.match(/^image-pin$/gm)).toHaveLength(3)
          expect(output).toContain(installation === 'writable' ? 'warnings=\n' : 'warnings=claude,codex,antigravity\n')
          for (const root of roots)
            expect(fs.readFileSync(path.join(root, 'account-and-history.json'), 'utf8')).toBe('preserve-me')
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    })
  }
})
