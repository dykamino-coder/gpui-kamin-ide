import { folders, tempDir, write } from './settings-folders.test-support'
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

import { AGENT_TEAMS_REPORTING_CONTRACT } from './bridge-default-claude-md'
import { applySyncData, writeSessionClaudeMd, writeSessionSettings } from './session-settings'

describe('session settings skills integration', () => {
  it('uses the exact user + project overlay on initial apply and refresh', () => {
    const settingsDir = path.join(tempDir(), 'session')
    write(settingsDir, 'CLAUDE.md', '# Session')
    write(settingsDir, '.claude/skills/stale/SKILL.md', 'stale')
    write(folders.user, 'skills/shared/SKILL.md', 'user')
    write(folders.user, 'skills/user-only/SKILL.md', 'user-only')
    write(folders.project, 'skills/shared/SKILL.md', 'project')
    write(folders.project, 'skills/project-only/SKILL.md', 'project-only')

    applySyncData(settingsDir, '0123456789abcdef', '/repo')

    const destination = path.join(settingsDir, '.claude', 'skills')
    expect(fs.existsSync(path.join(destination, 'stale/SKILL.md'))).toBe(false)
    expect(fs.readFileSync(path.join(destination, 'shared/SKILL.md'), 'utf-8')).toBe('project')
    expect(fs.readFileSync(path.join(destination, 'user-only/SKILL.md'), 'utf-8')).toBe('user-only')
    expect(fs.readFileSync(path.join(destination, 'project-only/SKILL.md'), 'utf-8')).toBe('project-only')
    expect(fs.existsSync(path.join(folders.user, 'skills/project-only/SKILL.md'))).toBe(false)

    fs.rmSync(path.join(folders.project, 'skills'), {
      recursive: true,
      force: true,
    })
    fs.rmSync(path.join(folders.user, 'skills/user-only'), {
      recursive: true,
      force: true,
    })
    applySyncData(settingsDir, '0123456789abcdef', '/repo')

    expect(fs.existsSync(path.join(destination, 'project-only/SKILL.md'))).toBe(false)
    expect(fs.existsSync(path.join(destination, 'user-only/SKILL.md'))).toBe(false)
    expect(fs.readFileSync(path.join(destination, 'shared/SKILL.md'), 'utf-8')).toBe('user')
  })

  it('keeps the Bridge team contract once and before synced instructions', () => {
    const settingsDir = path.join(tempDir(), 'session')
    fs.mkdirSync(settingsDir, { recursive: true })
    writeSessionClaudeMd(settingsDir)
    write(folders.user, 'CLAUDE.md', 'USER RULE')
    write(folders.project, 'CLAUDE.md', 'PROJECT RULE')

    applySyncData(settingsDir, '0123456789abcdef', 'C:\\repo')
    applySyncData(settingsDir, '0123456789abcdef', 'C:\\repo')

    const result = fs.readFileSync(path.join(settingsDir, 'CLAUDE.md'), 'utf-8')
    expect(result.split('## Delegation')).toHaveLength(2)
    expect(result).toContain(AGENT_TEAMS_REPORTING_CONTRACT)
    expect(result.indexOf('## Delegation')).toBeLessThan(result.indexOf('\n# User Instructions (synced)'))
    expect(result.indexOf('\n# User Instructions (synced)')).toBeLessThan(
      result.indexOf('\n# Project Instructions (synced)'),
    )
  })

  it('keeps Agent Teams enabled and the native SendMessage tool available', () => {
    const settingsDir = path.join(tempDir(), 'session')
    fs.mkdirSync(settingsDir, { recursive: true })
    fs.mkdirSync(folders.home, { recursive: true })

    const flagSettings = JSON.parse(writeSessionSettings('session-id', settingsDir, 'mcp-token'))

    const localSettings = JSON.parse(fs.readFileSync(path.join(settingsDir, '.claude', 'settings.local.json'), 'utf-8'))
    expect(localSettings.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1')
    expect(localSettings.env.CLAUDE_CODE_PROMPT_CACHE_TTL).toBe('1h')
    expect(localSettings.env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL).toBe('1h')
    expect(localSettings.env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS).toBe('350000')
    // Compaction policy rides the --settings flag, which outranks user/project/
    // local settings and the process env in CLI 2.1.322 (a stale profile value
    // cannot win); the shared local file no longer carries it.
    expect(flagSettings.env).toEqual({
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '600k',
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '86.2069',
    })
    expect(localSettings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined()
    expect(localSettings.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBeUndefined()
    expect(localSettings.env.DISABLE_AUTOUPDATER).toBe('1')

    const settings = JSON.parse(fs.readFileSync(path.join(settingsDir, '.claude', 'settings.json'), 'utf-8'))
    expect(settings.permissions.deny).not.toContain('SendMessage')
  })
})
