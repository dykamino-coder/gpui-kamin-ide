import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureTrustFlags } from './claude-trust'

let home: string
let file: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-trust-'))
  file = path.join(home, '.claude.json')
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

const dir = path.resolve('/work/chat')
const json = () => JSON.parse(fs.readFileSync(file, 'utf8'))

describe('trust flags in ~/.claude.json', () => {
  it('makes the file, and leaves one that says it all alone', () => {
    ensureTrustFlags(dir)
    expect(json()).toMatchObject({ hasCompletedOnboarding: true, numStartups: 5 })
    expect(json().projects[dir]).toEqual({
      hasTrustDialogAccepted: true,
      hasCompletedProjectOnboarding: true,
      mcpServerApprovals: { 'user-tools': 'approved' },
    })
    const write = vi.spyOn(fs, 'writeFileSync')
    ensureTrustFlags(dir)
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps everything else in the file', () => {
    const own = {
      numStartups: 40,
      oauthAccount: { a: 1 },
      projects: { '/other': { history: [1] }, [dir]: { cost: 2 } },
    }
    fs.writeFileSync(file, JSON.stringify(own))
    ensureTrustFlags(dir)
    expect(json()).toMatchObject(own)
    expect(fs.readdirSync(home)).toEqual(['.claude.json'])
  })

  it('puts a file aside that it cannot read, instead of losing it', () => {
    fs.writeFileSync(file, '{"oauthAccount":{"a":1},')
    ensureTrustFlags(dir)
    expect(json().projects[dir].hasTrustDialogAccepted).toBe(true)
    const aside = fs.readdirSync(home).find((name) => name.includes('unreadable'))!
    expect(fs.readFileSync(path.join(home, aside), 'utf8')).toBe('{"oauthAccount":{"a":1},')
  })

  it('leaves the old file whole when the new one cannot be written', () => {
    fs.writeFileSync(file, '{"numStartups":7}')
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('no space')
    })
    expect(() => ensureTrustFlags(dir)).toThrow('no space')
    expect(json()).toEqual({ numStartups: 7 })
    expect(fs.readdirSync(home)).toEqual(['.claude.json'])
  })
})
