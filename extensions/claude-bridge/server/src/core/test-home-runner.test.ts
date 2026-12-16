import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, expect, test } from 'vitest'
import { homeEnvironment } from '../../../packages/test-support/home-env.mjs'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

for (const entry of [
  '/repo/node_modules/.bin/vitest',
  '/repo/node_modules/vitest/vitest.mjs',
  'C:\\repo\\node_modules\\.bin\\vitest',
]) {
  for (const worker of [false, true]) {
    test(`${entry}: ${worker ? 'worker rejects' : 'coordinator permits'} runner summary writes`, () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'))
      roots.push(root)
      const summary = path.join(root, 'summary.txt')
      const setup = new URL('../../../packages/test-support/setup.mjs', import.meta.url).href
      const source = `
        import fs from 'node:fs'; import os from 'node:os';
        const info = os.userInfo();
        os.userInfo = () => ({...info, homedir:${JSON.stringify(root)}});
        process.argv[1] = ${JSON.stringify(entry)};
        await import(${JSON.stringify(setup)});
        fs.writeFileSync(${JSON.stringify(summary)}, 'report');
      `
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          ...homeEnvironment(root),
          BRIDGE_TEST_HOME_GUARD_PID: '',
          BRIDGE_TEST_ISOLATED_ROOT: '',
          CI: '',
          VITEST_WORKER_ID: worker ? '1' : '',
        },
      })
      expect(result.status, result.stderr).toBe(worker ? 1 : 0)
      expect(fs.existsSync(summary)).toBe(!worker)
      if (worker) expect(result.stderr).toContain('Bridge home sentinel: blocked real-home write')
      else expect(fs.readFileSync(summary, 'utf8')).toBe('report')
    })
  }
}
