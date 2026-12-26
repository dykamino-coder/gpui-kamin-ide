import { describe, expect, it, vi, onTestFinished } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import { sessionInstructions } from './session-instructions'
import { engineDescriptor } from '../engine/engines'

describe('sessionInstructions tool naming hygiene across engines', () => {
  it.each(['codex', 'antigravity'] as const)(
    'uses %s discovery and native delegation without Claude-only instructions',
    (engine) => {
      const text = sessionInstructions({ cwd: '/project' }, engine)
      expect(text).not.toMatch(/TaskOutput|ToolSearch|team-lead|SendMessage|Permission prompts are disabled/)
      expect(text).toContain('check what happened')
      expect(text).toContain('not an answer or approval')
      expect(text).toContain('already authorized')
      if (engine === 'codex') {
        expect(text).toContain('ALL_TOOLS')
        expect(text).toContain('tool_search')
        expect(text).not.toContain('call_mcp_tool')
      } else {
        expect(text).toContain('call_mcp_tool')
        expect(text).not.toContain('ALL_TOOLS')
      }
    },
  )

  it('offers direct code-mode calls only for tools the host can execute', () => {
    const host = { tools: ['Read', 'Grep'], platform: 'linux', place: 'the workspace' }
    const text = sessionInstructions({ cwd: '/project', host }, 'codex')
    expect(text).toContain('tools.mcp__bridge__Read({file_path})')
    expect(text).toContain('tools.mcp__bridge__Grep({pattern, glob, output_mode:"content"})')
    expect(text).not.toMatch(/tools\.mcp__\w+__(Glob|TodoList)\(/)
    const all = sessionInstructions({ cwd: '/project' }, 'codex')
    expect(all).toMatch(/tools\.mcp__bridge(?:_more)?__TodoList\(\{\}\)/)
    expect(all).not.toContain('mcp__user-tools__')
    expect(sessionInstructions({ cwd: '/project', host }, 'antigravity')).not.toContain('tools.mcp__')
  })

  it.each(['codex', 'antigravity'] as const)(
    'refreshes %s skill discovery after sync without asking for an empty catalog',
    (engine) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-skill-sync-'))
      vi.stubEnv('BRIDGE_SYNC_BASE', tmp)
      onTestFinished(() => {
        vi.unstubAllEnvs()
        fs.rmSync(tmp, { recursive: true, force: true })
      })
      const bearerHash = 'a1b2c3d4e5f60718'
      const cwd = '/work/proj'
      const instructions = () => sessionInstructions({ cwd, bearerHash }, engine)
      const user = getUserSyncDir(bearerHash)
      const project = getProjectSyncDir(bearerHash, cwd)
      const tool = 'ListWorkspaceSkills'
      expect(instructions()).not.toContain(tool)
      for (const root of [
        path.join(user, 'skills'),
        path.join(project, 'skills'),
        path.join(user, 'plugins'),
        path.join(project, 'plugins'),
      ]) {
        fs.mkdirSync(root, { recursive: true })
        if (root === path.join(project, 'plugins')) fs.writeFileSync(path.join(project, 'plugins.json'), '{}')
        expect(instructions()).not.toContain(tool)
        const file = path.join(root, 'entry.md')
        fs.writeFileSync(file, 'data')
        expect(instructions()).toContain(tool)
        fs.unlinkSync(file)
        expect(instructions()).not.toContain(tool)
      }
    },
  )

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: never advertises ListAgents and prefixes project_session_subagents with the engine prefix',
    (engine) => {
      const { name, family } = engineDescriptor(engine).mcpTool
      const text = sessionInstructions({ cwd: '/project' }, engine)

      expect(text).not.toContain('ListAgents')
      expect(text).toContain(name('project_sessions_list'))
      expect(text).toContain(`${name('project_session_subagents')}(session_id)`)
      expect(text).toContain(`${name('project_session_read')}(session_id, agent_id, tail)`)
      expect(text).toContain(`never prefix native or undeclared agent tools with \`${family}\``)
    },
  )
})
