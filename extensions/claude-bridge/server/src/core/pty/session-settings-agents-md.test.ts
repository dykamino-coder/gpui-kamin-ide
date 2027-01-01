// AGENTS.md sync: Bridge reproduces Claude CLI's default instruction rule
// (`claude-md-or-agents-md`, CLI 2.1.277+) because the CLI's cwd is the
// session settingsDir, whose Bridge-written CLAUDE.md always exists.
import { folders, settingsDir, tempDir, write } from './settings-folders.test-support'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

import { invalidateRules } from '../sync/rule-index'
import { applySyncData, pickInstructionFile, settingsDenyRules, writeSessionClaudeMd } from './session-settings'
import { BRIDGE_DEFAULT_CLAUDE_MD } from './bridge-default-claude-md'
import { BRIDGE_ONLY_MCP_TOOLS, getDisallowedBuiltinTools } from './session-env'

const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8')
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, rel))

beforeEach(() => write(settingsDir, 'CLAUDE.md', '# Bridge session\n'))
afterEach(() => invalidateRules(folders.user))

describe('AGENTS.md sync', () => {
  it('replaces synced text that has top-level headings of its own', () => {
    write(folders.user, 'CLAUDE.md', '# Mine\n\nold user rule')
    write(folders.project, 'CLAUDE.md', '# Project\n\nold project rule')
    applySyncData(settingsDir, '0123456789abcdef', '/work')
    write(folders.user, 'CLAUDE.md', '# Mine\n\nnew user rule')
    write(folders.project, 'CLAUDE.md', '# Project\n\nnew project rule')
    applySyncData(settingsDir, '0123456789abcdef', '/work')
    expect(read(settingsDir, 'CLAUDE.md')).toBe(
      '# Bridge session\n\n# User Instructions (synced)\n\n# Mine\n\nnew user rule\n\n# Project Instructions (synced)\n\n# Project\n\nnew project rule\n',
    )
  })

  it('tells Claude of the rules that come with the files they are for', () => {
    write(folders.user, 'rules/py.md', '---\npaths: "**/*.py"\n---\nUse tabs')
    applySyncData(settingsDir, '0123456789abcdef', '/work')
    const session = read(settingsDir, 'CLAUDE.md')
    expect(session).toContain('# Rules for certain files (synced)')
    expect(session).toContain('- user, rules/py.md: `**/*.py`')
    expect(session).not.toContain('Use tabs')
    fs.rmSync(path.join(folders.user, 'rules'), { recursive: true })
    invalidateRules(folders.user) // This fixture removes files outside the publication transaction.
    applySyncData(settingsDir, '0123456789abcdef', '/work')
    expect(read(settingsDir, 'CLAUDE.md')).toBe('# Bridge session\n')
  })

  it('installs one full standing prompt even without a user working directory', () => {
    writeSessionClaudeMd(settingsDir)
    write(folders.user, 'CLAUDE.md', 'user-rule')
    applySyncData(settingsDir, '0123456789abcdef', undefined)
    applySyncData(settingsDir, '0123456789abcdef', undefined)
    const session = read(settingsDir, 'CLAUDE.md')
    expect(session.split(BRIDGE_DEFAULT_CLAUDE_MD)).toHaveLength(2)
    expect(session.split('user-rule')).toHaveLength(2)
    expect(session).not.toContain('undefined')
  })

  it('leaves the global CLAUDE.md of the home alone', () => {
    write(folders.home, '.claude/CLAUDE.md', 'my own rules\n')
    write(folders.user, 'CLAUDE.md', 'user-rule')
    applySyncData(settingsDir, '0123456789abcdef', undefined)
    expect(read(folders.home, '.claude/CLAUDE.md')).toBe('my own rules\n')
  })

  it('uses project AGENTS.md pair in the CLAUDE.md slots when the project has no CLAUDE.md', () => {
    write(folders.project, 'AGENTS.md', 'agents-root-rule\n')
    write(folders.project, '.claude/AGENTS.md', 'agents-dot-rule\n')

    applySyncData(settingsDir, '0123456789abcdef', '/repo')

    const session = read(settingsDir, 'CLAUDE.md')
    expect(session).toContain('# Project Instructions (synced)\n\nagents-root-rule')
    expect(read(settingsDir, '.claude/CLAUDE.md')).toBe('agents-dot-rule\n')
    // No raw copy: the content already sits where CLAUDE.md would be.
    expect(exists(settingsDir, 'AGENTS.md')).toBe(false)
    expect(exists(settingsDir, '.claude/AGENTS.md')).toBe(false)
  })

  it('keeps both when the project has CLAUDE.md: CLAUDE.md feeds instructions, AGENTS.md is mirrored raw', () => {
    write(folders.project, 'CLAUDE.md', 'claude-root-rule\n')
    write(folders.project, 'AGENTS.md', 'agents-root-rule\n')
    write(folders.project, '.claude/AGENTS.md', 'agents-dot-rule\n')

    applySyncData(settingsDir, '0123456789abcdef', '/repo')

    const session = read(settingsDir, 'CLAUDE.md')
    expect(session).toContain('claude-root-rule')
    expect(session).not.toContain('agents-root-rule')
    expect(read(settingsDir, 'AGENTS.md')).toBe('agents-root-rule\n')
    expect(read(settingsDir, '.claude/AGENTS.md')).toBe('agents-dot-rule\n')
    expect(exists(settingsDir, '.claude/CLAUDE.md')).toBe(false)
  })

  it("a project .claude/CLAUDE.md alone also counts as the project's own CLAUDE.md", () => {
    write(folders.project, '.claude/CLAUDE.md', 'dot-claude-rule\n')
    write(folders.project, 'AGENTS.md', 'agents-root-rule\n')

    applySyncData(settingsDir, '0123456789abcdef', '/repo')

    expect(read(settingsDir, 'CLAUDE.md')).not.toContain('agents-root-rule')
    expect(read(settingsDir, '.claude/CLAUDE.md')).toBe('dot-claude-rule\n')
    expect(read(settingsDir, 'AGENTS.md')).toBe('agents-root-rule\n')
  })

  it('re-apply is idempotent and drops stale raw mirrors after AGENTS.md is removed', () => {
    write(folders.project, 'CLAUDE.md', 'claude-root-rule\n')
    write(folders.project, 'AGENTS.md', 'agents-root-rule\n')
    applySyncData(settingsDir, '0123456789abcdef', '/repo')
    fs.rmSync(path.join(folders.project, 'AGENTS.md'))
    applySyncData(settingsDir, '0123456789abcdef', '/repo')

    expect(exists(settingsDir, 'AGENTS.md')).toBe(false)
    expect(read(settingsDir, 'CLAUDE.md').split('# Project Instructions (synced)').length).toBe(2)
  })

  it('user-level AGENTS.md is used only without a user CLAUDE.md', () => {
    write(folders.user, 'AGENTS.md', 'user-agents-rule\n')
    applySyncData(settingsDir, '0123456789abcdef', undefined)
    expect(read(settingsDir, 'CLAUDE.md')).toContain('# User Instructions (synced)\n\nuser-agents-rule')

    write(folders.user, 'CLAUDE.md', 'user-claude-rule\n')
    applySyncData(settingsDir, '0123456789abcdef', undefined)
    const session = read(settingsDir, 'CLAUDE.md')
    expect(session).toContain('user-claude-rule')
    expect(session).not.toContain('user-agents-rule')
  })

  it('pickInstructionFile treats an empty CLAUDE.md as present', () => {
    const dir = tempDir()
    write(dir, 'CLAUDE.md', '')
    write(dir, 'AGENTS.md', 'fallback')
    expect(pickInstructionFile(dir, 'CLAUDE.md', 'AGENTS.md')).toEqual({ name: 'CLAUDE.md', content: '' })
    fs.rmSync(path.join(dir, 'CLAUDE.md'))
    expect(pickInstructionFile(dir, 'CLAUDE.md', 'AGENTS.md')).toEqual({ name: 'AGENTS.md', content: 'fallback' })
    fs.rmSync(path.join(dir, 'AGENTS.md'))
    expect(pickInstructionFile(dir, 'CLAUDE.md', 'AGENTS.md')).toBeNull()
  })

  it('settings deny keeps every native tool except Read, which only the CLI flag disables', () => {
    const flag = getDisallowedBuiltinTools()
    expect(flag).toContain('Read')
    expect(settingsDenyRules()).not.toContain('Read')
    expect(settingsDenyRules()).toEqual(flag.filter((t) => t !== 'Read'))
  })

  it('denies only names that shadow a native tool', () => {
    const flag = getDisallowedBuiltinTools()
    for (const name of BRIDGE_ONLY_MCP_TOOLS) expect(flag).not.toContain(name)
    for (const name of ['Bash', 'PowerShell', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'TodoWrite', 'Monitor'])
      expect(flag).toContain(name)
  })
})
