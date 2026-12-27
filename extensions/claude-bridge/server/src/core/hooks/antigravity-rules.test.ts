import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { antigravityToolRules, forgetToolRules } from './antigravity-rules'

it('uses one generation for both shell and file tool results until publication', () => {
  const settings = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'))
  const dir = path.join(settings, '.agents')
  const save = (body: string) =>
    fs.writeFileSync(path.join(dir, 'bridge-conditional-rules.json'), JSON.stringify([{ patterns: ['src/**'], body }]))
  const read = () => antigravityToolRules(settings, '/work', 'Read', { file_path: 'src/a.ts' })
  fs.mkdirSync(dir, { recursive: true })
  const spy = vi.spyOn(fs, 'readFileSync')
  try {
    const plugin = path.join(dir, 'plugins', 'one')
    fs.mkdirSync(plugin, { recursive: true })
    fs.writeFileSync(
      path.join(plugin, 'bridge-conditional-rules.json'),
      JSON.stringify([{ patterns: ['src/**'], body: 'PLUGIN' }]),
    )
    save('OLD')
    spy.mockImplementationOnce(() => {
      throw Object.assign(new Error('fault'), { code: 'EIO' })
    })
    expect(read).toThrow('fault')
    expect(read()).toEqual(['OLD'])
    spy.mockClear()
    expect(read()).toEqual(['OLD'])
    expect(spy).not.toHaveBeenCalled()
    save('NEW')
    forgetToolRules(settings)
    expect(antigravityToolRules(settings, '/work', 'Bash', { command: 'cat src/a.ts' }, 'source')).toEqual(['NEW'])
    expect(
      antigravityToolRules(settings, '/work', 'Bash', { command: 'cat src/a.ts' }, '(Bash completed with no output)'),
    ).toEqual([])
  } finally {
    spy.mockRestore()
    fs.rmSync(settings, { recursive: true, force: true })
  }
})
