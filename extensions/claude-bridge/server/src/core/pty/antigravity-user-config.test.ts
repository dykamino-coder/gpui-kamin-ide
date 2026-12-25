import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { antigravityDriver } from './antigravity-driver'
import { configuredAntigravityAgentTool, prepareAntigravityUserConfiguration } from './antigravity-user-config'
import { antigravityUserHooks } from '../hooks/antigravity-hooks'
import { clearHookNotices, hookNoticeEntries } from '../hooks/hook-notices'
import type { PtySession } from '../types/pty'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (token: string) => path.join(state.root, token, 'user'),
  getProjectSyncDir: (token: string) => path.join(state.root, token, 'project'),
}))

afterEach(() => {
  vi.restoreAllMocks()
  if (state.root) fs.rmSync(state.root, { recursive: true, force: true })
})

describe('Antigravity user configuration capability', () => {
  function fixture() {
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-config-'))
    const write = (relative: string, content: string) => {
      const file = path.join(state.root, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }
    const session = {
      id: `config-${state.root}`,
      settingsDir: path.join(state.root, 'session'),
      bearerHash: 'alice',
      cwd: '/workspace',
      registeredTools: [],
      mcpEndpoint: { id: 'endpoint', token: 'test' },
    } as unknown as PtySession
    return { write, session }
  }

  it('writes native skill entrypoints directly and still overlays project files and resources', () => {
    const { write, session } = fixture()
    write('alice/user/skills/review/SKILL.md', 'USER_BODY')
    write('alice/user/skills/review/reference.txt', 'RESOURCE')
    write('alice/project/skills/review/SKILL.md', '---\nuser-invocable: false\n---\nPROJECT_BODY')
    write('alice/user/skills/other/SKILL.md', 'OTHER')
    write('alice/user/skills/flat.md', 'FLAT')
    write('alice/user/skills/lower/skill.md', 'LOWER')
    write('alice/user/skills/mixed/SKILL.md', 'USER')
    write('alice/project/skills/mixed/skill.md', 'PROJECT')
    write('alice/user/plugins/demo/.claude-plugin/plugin.json', '{"name":"demo"}')
    write('alice/user/plugins/demo/skills/plugin/SKILL.md', 'PLUGIN')
    const copies = vi.spyOn(fs, 'copyFileSync')
    const prepared = prepareAntigravityUserConfiguration(session)
    try {
      prepared.activate()
      prepared.apply()
      const read = (relative: string) => fs.readFileSync(path.join(session.settingsDir, '.agents', relative), 'utf8')
      const published = read('skills/review/SKILL.md')
      expect(published).toContain('PROJECT_BODY')
      expect(published).not.toContain('USER_BODY')
      expect(parse(published.split('---')[1]!)).toMatchObject({ name: 'review', 'disable-slash-command': true })
      expect(read('skills/review/reference.txt')).toBe('RESOURCE')
      expect(read('skills/flat/SKILL.md')).toContain('FLAT')
      expect(read('skills/lower/SKILL.md')).toContain('LOWER')
      expect(read('skills/mixed/SKILL.md')).toContain('name: mixed')
      expect(read('skills/mixed/SKILL.md')).toContain('PROJECT')
      expect(read('plugins/demo/skills/plugin/SKILL.md')).toContain('name: plugin')
      expect(fs.readFileSync(path.join(state.root, 'alice/user/skills/other/SKILL.md'), 'utf8')).toBe('OTHER')
      expect(copies.mock.calls.filter(([file]) => path.basename(String(file)) === 'SKILL.md')).toHaveLength(0)
    } finally {
      prepared.dispose()
    }
  })

  it.each([
    ['rules/broken.md', '---\npaths: ["{one}"]\n---\nbroken'],
    ['plugins/broken/.claude-plugin/plugin.json', '{invalid'],
  ])('excludes only the malformed %s and explains its source', (component, content) => {
    const { write, session } = fixture()
    write(`alice/user/${component}`, content)
    write('alice/user/skills/healthy/SKILL.md', 'HEALTHY_NEIGHBOR')
    const prepared = prepareAntigravityUserConfiguration(session)
    prepared.activate()
    prepared.apply()
    expect(fs.readFileSync(path.join(session.settingsDir, '.agents/skills/healthy/SKILL.md'), 'utf8')).toContain(
      'HEALTHY_NEIGHBOR',
    )
    expect(
      hookNoticeEntries(session.id)
        .map((entry) => entry.content)
        .join('\n'),
      // The notice names the file by its path on this machine.
    ).toContain(path.normalize(component))
    prepared.dispose()
    clearHookNotices(session.id)
  })

  it.each(['command', 'plugin'])('isolates a duplicate %s name without rejecting the session', (kind) => {
    const { write, session } = fixture()
    if (kind === 'command') {
      write('alice/user/skills/shared/SKILL.md', 'ACCEPTED_SKILL')
      write('alice/user/commands/shared.md', 'COLLIDING_COMMAND')
    } else {
      write('alice/user/plugins/one/.claude-plugin/plugin.json', '{"name":"shared"}')
      write('alice/user/plugins/two/.claude-plugin/plugin.json', '{"name":"shared"}')
    }
    write('alice/user/skills/healthy/SKILL.md', 'HEALTHY_NEIGHBOR')
    const prepared = prepareAntigravityUserConfiguration(session)
    prepared.activate()
    prepared.apply()
    expect(fs.existsSync(path.join(session.settingsDir, '.agents/skills/healthy/SKILL.md'))).toBe(true)
    expect(
      hookNoticeEntries(session.id)
        .map((entry) => entry.content)
        .join('\n'),
    ).toMatch(/share|Duplicate/)
    prepared.dispose()
    clearHookNotices(session.id)
  })
  it.each([
    ['commands/review.md', 'COLLIDING_COMMAND'],
    ['skills/review.md', '---\ndescription: flat skill\n---\nCOLLIDING_SKILL'],
  ])('a file occupying the name of %s excludes only that component', (component, content) => {
    const { write, session } = fixture()
    write('alice/user/skills/review', 'PLAIN_FILE_WITHOUT_EXTENSION')
    write(`alice/user/${component}`, content)
    write('alice/user/skills/healthy/SKILL.md', 'HEALTHY_NEIGHBOR')
    const prepared = prepareAntigravityUserConfiguration(session)
    expect(() => {
      prepared.activate()
      prepared.apply()
    }).not.toThrow()
    expect(fs.existsSync(path.join(session.settingsDir, '.agents/skills/healthy/SKILL.md'))).toBe(true)
    expect(
      hookNoticeEntries(session.id)
        .map((entry) => entry.content)
        .join('\n'),
    ).toContain('already a file')
    prepared.dispose()
    clearHookNotices(session.id)
  })
  it.each(['[file-path] | [component-name]', '[a] | [b]', 'example: value', '"unclosed', 'text\tvalue', ''])(
    'publishes a working command with tolerant frontmatter on launch and replacement: %j',
    (hint) => {
      const { write, session } = fixture()
      write(
        'alice/user/commands/example.md',
        `---\ndescription: Example command\nargument-hint: ${hint}\n---\nCOMMAND_BODY $ARGUMENTS`,
      )
      for (const state of ['starting', 'running'] as const) {
        session.state = state
        const prepared = prepareAntigravityUserConfiguration(session)
        prepared.activate()
        prepared.apply()
        const command = fs.readFileSync(path.join(session.settingsDir, '.agents/skills/example/SKILL.md'), 'utf8')
        expect(command).toContain('COMMAND_BODY $ARGUMENTS')
        expect(command).toContain('description: Example command')
        prepared.dispose()
      }
    },
  )

  it('materializes a command body even when its entire header is unparseable', () => {
    const { write, session } = fixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    write('alice/user/commands/broken.md', '---\n[broken header\n---\nCOMMAND_BODY $ARGUMENTS')
    const prepared = prepareAntigravityUserConfiguration(session)
    prepared.activate()
    prepared.apply()
    expect(fs.readFileSync(path.join(session.settingsDir, '.agents/skills/broken/SKILL.md'), 'utf8')).toContain(
      'COMMAND_BODY $ARGUMENTS',
    )
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ source: expect.stringContaining('broken.md'), reason: 'expected key: value' }),
    )
    prepared.dispose()
  })

  it.each(['tools:\n- Read', 'tools: [Read', 'disallowedTools: [Write'])(
    'never widens agent tools when recovering %s',
    (restriction) => {
      const { write, session } = fixture()
      session.registeredTools = [
        { name: 'Write', description: 'must not be exposed', inputSchema: { type: 'object' } },
      ] as never
      write('alice/user/agents/reviewer.md', `---\ndescription: Review: staged changes\n${restriction}\n---\nReview`)
      const prepared = prepareAntigravityUserConfiguration(session)
      prepared.activate()
      prepared.apply()
      const published = fs.readFileSync(path.join(session.settingsDir, '.agents/agents/reviewer.md'), 'utf8')
      const native = parse(published.split('---')[1]!)
      expect(native.mcpServers.flatMap((server: { enabledTools: string[] }) => server.enabledTools)).toEqual(
        restriction === 'tools:\n- Read' ? ['Read'] : [],
      )
      prepared.dispose()
    },
  )

  it.each([undefined, '*'])(
    'resolves inherited tools at publication while retaining accepted agent sources: %s',
    (tools) => {
      const { write, session } = fixture()
      write('alice/user/agents/reviewer.md', `---\nname: reviewer\n${tools ? 'tools: "*"\n' : ''}---\nACCEPTED_AGENT`)
      const prepared = prepareAntigravityUserConfiguration(session)
      write('alice/user/agents/reviewer.md', '---\nname: reviewer\ntools: Read\n---\nUNACCEPTED_AGENT')
      session.registeredTools = [
        { name: 'LateTool', description: 'Registered while busy', inputSchema: { type: 'object' } },
      ] as never
      prepared.activate()
      expect(prepared.apply()).toBe(true)
      const published = fs.readFileSync(path.join(session.settingsDir, '.agents/agents/reviewer.md'), 'utf8')
      expect(published).toContain('LateTool')
      expect(published).toContain('ACCEPTED_AGENT')
      expect(published).not.toContain('UNACCEPTED_AGENT')
      // Retrying before the reload reached Enter must remain possible.
      expect(prepared.apply()).toBe(true)
      prepared.dispose()
    },
  )

  it('coalesces matching queued uploads without losing a replacement, cancellation or retry', () => {
    const { write, session } = fixture()
    session.state = 'running'
    write('alice/user/skills/review/SKILL.md', 'FIRST')
    const prepare = antigravityDriver.userConfiguration!.prepare!
    const first = prepare(session, 'revision-1')!
    first.activate()
    const writes = vi.spyOn(fs, 'writeFileSync')
    expect(prepare(session, 'revision-1')).toBeUndefined()
    expect(writes).not.toHaveBeenCalled()
    write('alice/user/skills/review/SKILL.md', 'SECOND')
    const replacement = prepare(session, 'revision-2')!
    first.dispose()
    replacement.activate()
    expect(prepare(session, 'revision-2')).toBeUndefined()
    replacement.dispose()
    const retry = prepare(session, 'revision-2')!
    retry.activate()
    expect(retry.apply()).toBe(true)
    expect(fs.readFileSync(path.join(session.settingsDir, '.agents/skills/review/SKILL.md'), 'utf8')).toContain(
      'SECOND',
    )
    retry.submitted?.()
    retry.dispose()
  })

  it('reuses acknowledged files only for matching tools, endpoint and on-disk revision', () => {
    const { write, session } = fixture()
    session.state = 'running'
    write('alice/user/agents/reviewer.md', '---\nname: reviewer\n---\nReview')
    const prepare = () => antigravityDriver.userConfiguration!.prepare!(session, 'same-source')
    const publish = () => {
      const snapshot = prepare()!
      snapshot.activate()
      snapshot.apply()
      snapshot.submitted?.()
      snapshot.dispose()
    }
    publish()
    const writes = vi.spyOn(fs, 'writeFileSync')
    expect(prepare()).toBeUndefined()
    expect(writes).not.toHaveBeenCalled()
    session.registeredTools = [{ name: 'LateTool', description: 'Late', inputSchema: { type: 'object' } }] as never
    publish()
    const agent = path.join(session.settingsDir, '.agents/agents/reviewer.md')
    expect(fs.readFileSync(agent, 'utf8')).toContain('LateTool')
    session.mcpEndpoint = { id: 'changed-endpoint', token: 'fixture' }
    publish()
    expect(fs.readFileSync(agent, 'utf8')).toContain('changed-endpoint')
    fs.unlinkSync(path.join(session.settingsDir, '.agents/.bridge-config-revision'))
    publish()
    expect(prepare()).toBeUndefined()
  })

  it('never suppresses recovery of a failed or unacknowledged publication', () => {
    const { write, session } = fixture()
    session.state = 'running'
    write('alice/user/skills/retry/SKILL.md', 'RETRY')
    const prepare = () => antigravityDriver.userConfiguration!.prepare!(session, 'retry')
    const failed = prepare()!
    failed.activate()
    const writeFile = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    expect(() => failed.apply()).toThrow('disk full')
    writeFile.mockRestore()
    failed.dispose()
    const pending = prepare()!
    pending.activate()
    expect(pending.apply()).toBe(true)
    pending.dispose()
    const retry = prepare()!
    retry.activate()
    expect(retry.apply()).toBe(true)
    retry.submitted?.()
    retry.dispose()
    expect(prepare()).toBeUndefined()
  })

  it('retains reload debt across replacement snapshots until Enter acknowledges publication', () => {
    const { write, session } = fixture()
    session.state = 'running'
    write('alice/user/skills/retry/SKILL.md', 'ACCEPTED_RELOAD')
    const first = prepareAntigravityUserConfiguration(session)
    first.activate()
    expect(first.apply()).toBe(true)
    first.dispose()
    const retry = prepareAntigravityUserConfiguration(session)
    retry.activate()
    expect(retry.apply()).toBe(true)
    retry.submitted?.()
    retry.dispose()
    const acknowledged = prepareAntigravityUserConfiguration(session)
    acknowledged.activate()
    expect(acknowledged.apply()).toBe(false)
    acknowledged.dispose()
  })

  it('keeps actual tools closed after a publication error until the accepted configuration recovers', async () => {
    const { write, session } = fixture()
    antigravityDriver.userConfiguration?.refresh(session)
    write(
      'alice/user/settings.json',
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'deny-read' }] }] },
      }),
    )
    const prepared = prepareAntigravityUserConfiguration(session)
    prepared.activate()
    const writeFile = fs.writeFileSync
    const failure = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (String(file).endsWith('.bridge-config-revision')) throw new Error('publication unavailable')
      return writeFile(file, ...args)
    })
    expect(() => prepared.apply()).toThrow('publication unavailable')
    prepared.dispose()
    const native = {
      conversationId: 'parent',
      toolCall: { id: 'failed-publication-read', name: 'mcp_bridge_Read', args: { file_path: '/workspace/secret' } },
    }
    expect(await antigravityUserHooks(session, 'PreToolUse', native)).toMatchObject({ decision: 'deny' })
    expect(await antigravityUserHooks(session, 'PostToolUse', native)).toHaveProperty('overwriteResult')
    failure.mockRestore()
    // A successful, current replacement is the only operation that reopens tools.
    write('alice/user/settings.json', '{}')
    antigravityDriver.userConfiguration?.refresh(session)
    expect(
      await antigravityUserHooks(session, 'PreToolUse', {
        ...native,
        toolCall: { ...native.toolCall, id: 'recovered-read' },
      }),
    ).not.toHaveProperty('decision', 'deny')
  })

  it.each(['write', 'rename', 'realpath', 'cleanup'] as const)(
    'retries the same accepted generation after %s fails without opening tools',
    async (operation) => {
      const { write, session } = fixture()
      session.state = 'running'
      antigravityDriver.userConfiguration?.refresh(session)
      const previous = path.dirname(fs.realpathSync(path.join(session.settingsDir, '.agents')))
      write('alice/user/skills/retry/SKILL.md', 'ACCEPTED_AFTER_IO_FAILURE')
      write(
        'alice/user/settings.json',
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo permitted' }] }],
          },
        }),
      )
      const accepted = prepareAntigravityUserConfiguration(session)
      accepted.activate()
      const fail = () => {
        throw new Error(`injected ${operation}`)
      }
      const originalWrite = fs.writeFileSync
      const originalRename = fs.renameSync
      const originalRealpath = fs.realpathSync
      const originalRm = fs.rmSync
      const failure =
        operation === 'write'
          ? vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
              if (String(file).endsWith('.bridge-config-revision')) return fail()
              return originalWrite(file, ...args)
            })
          : operation === 'rename'
            ? vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
                if (path.basename(String(from)) === 'pointer') return fail()
                return originalRename(from, to)
              })
            : operation === 'realpath'
              ? vi.spyOn(fs, 'realpathSync').mockImplementation((file, ...args) => {
                  if (String(file) === path.join(session.settingsDir, '.agents')) return fail()
                  return originalRealpath(file, ...args)
                })
              : vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
                  if (String(file) === previous) return fail()
                  return originalRm(file, options)
                })
      expect(() => accepted.apply()).toThrow(`injected ${operation}`)
      const native = { conversationId: 'parent', toolCall: { id: 'during-failure', name: 'mcp_bridge_Read', args: {} } }
      expect(await antigravityUserHooks(session, 'PreToolUse', native)).toMatchObject({ decision: 'deny' })
      expect(await antigravityUserHooks(session, 'PostToolUse', native)).toHaveProperty('overwriteResult')
      failure.mockRestore()
      expect(accepted.apply()).toBe(true)
      expect(fs.readFileSync(path.join(session.settingsDir, '.agents/skills/retry/SKILL.md'), 'utf8')).toContain(
        'ACCEPTED_AFTER_IO_FAILURE',
      )
      expect(
        await antigravityUserHooks(session, 'PreToolUse', {
          ...native,
          toolCall: { ...native.toolCall, id: 'after-recovery' },
        }),
      ).not.toHaveProperty('decision', 'deny')
      accepted.submitted?.()
      accepted.dispose()
      const same = prepareAntigravityUserConfiguration(session)
      same.activate()
      expect(same.apply()).toBe(false)
      same.dispose()
    },
  )

  it('keeps native reload owed when a post-publication realpath check fails', () => {
    const { write, session } = fixture()
    session.state = 'running'
    write('alice/user/skills/retry/SKILL.md', 'POST_PUBLICATION_REALPATH')
    const accepted = prepareAntigravityUserConfiguration(session)
    accepted.activate()
    const originalRename = fs.renameSync
    const originalRealpath = fs.realpathSync
    let published = false
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      const result = originalRename(from, to)
      if (path.basename(String(from)) === 'pointer') published = true
      return result
    })
    const realpath = vi.spyOn(fs, 'realpathSync').mockImplementation((file, ...args) => {
      if (published && String(file) === path.join(session.settingsDir, '.agents'))
        throw new Error('post-publication realpath unavailable')
      return originalRealpath(file, ...args)
    })
    try {
      accepted.apply()
    } catch (error) {
      expect(String(error)).toContain('post-publication realpath unavailable')
    } finally {
      realpath.mockRestore()
      rename.mockRestore()
    }
    expect(published).toBe(true)
    // A retry owns the already published snapshot, including its revision file.
    // It must finish the reload without publishing that snapshot a second time.
    const republish = vi.spyOn(fs, 'renameSync')
    expect(accepted.apply()).toBe(true)
    expect(republish).not.toHaveBeenCalled()
    republish.mockRestore()
    accepted.dispose()
    const retry = prepareAntigravityUserConfiguration(session)
    retry.activate()
    expect(retry.apply()).toBe(true)
    retry.submitted?.()
    retry.dispose()
  })

  it.each(['realpath', 'cleanup'] as const)(
    'retries replaced generation disposal after %s without releasing its successor',
    async (operation) => {
      const { write, session } = fixture()
      antigravityDriver.userConfiguration?.refresh(session)
      const first = prepareAntigravityUserConfiguration(session)
      first.activate()
      write(
        'alice/user/settings.json',
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo permitted' }] }],
          },
        }),
      )
      const successor = prepareAntigravityUserConfiguration(session)
      successor.activate()
      const failure =
        operation === 'realpath'
          ? vi.spyOn(fs, 'realpathSync').mockImplementation(() => {
              throw new Error('disposal unavailable')
            })
          : vi.spyOn(fs, 'rmSync').mockImplementation(() => {
              throw new Error('disposal unavailable')
            })
      expect(() => first.dispose()).toThrow('disposal unavailable')
      failure.mockRestore()
      expect(() => first.dispose()).not.toThrow()
      const native = {
        conversationId: 'parent',
        toolCall: { id: 'successor-pending', name: 'mcp_bridge_Read', args: {} },
      }
      expect(await antigravityUserHooks(session, 'PreToolUse', native)).toMatchObject({ decision: 'deny' })
      successor.apply()
      expect(
        await antigravityUserHooks(session, 'PreToolUse', {
          ...native,
          toolCall: { ...native.toolCall, id: 'successor-published' },
        }),
      ).not.toHaveProperty('decision', 'deny')
      successor.dispose()
    },
  )

  it('materializes an exact session snapshot with project precedence and converted commands and agents', async () => {
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-config-'))
    const write = (rel: string, text: string) => {
      const file = path.join(state.root, rel)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
    }
    write('alice/user/skills/review/SKILL.md', 'Review the user request.')
    write('alice/project/skills/review/SKILL.md', '---\nname: review\ndescription: Project review\n---\nProject wins.')
    write(
      'alice/user/skills/internal/SKILL.md',
      '---\nname: internal\ndescription: Internal helper\nuser-invocable: false\n---\nUse mcp__user-tools__Read.',
    )
    write('alice/user/commands/team/check.md', '---\ndescription: Check changes\n---\nCheck $ARGUMENTS and $1.')
    write(
      'alice/user/agents/reviewer.md',
      '---\nname: reviewer\ndescription: Review changes\ntools: Read, Grep\n---\nReview carefully.',
    )
    write('alice/project/rules/style.md', '---\npaths:\n  - "src/**"\n---\nSTYLE_SENTINEL')
    const dir = path.join(state.root, 'session')
    const capability = antigravityDriver.userConfiguration
    await capability?.refresh({
      settingsDir: dir,
      bearerHash: 'alice',
      cwd: '/workspace',
      mcpEndpoint: { id: 'endpoint', token: 'secret' },
    } as never)
    expect(fs.readFileSync(path.join(dir, '.agents/skills/review/SKILL.md'), 'utf8')).toContain('Project wins.')
    const internal = fs.readFileSync(path.join(dir, '.agents/skills/internal/SKILL.md'), 'utf8')
    expect(internal).toContain('disable-slash-command: true')
    expect(internal).toContain('mcp_bridge_Read')
    expect(fs.readFileSync(path.join(dir, '.agents/skills/team-check/SKILL.md'), 'utf8')).toContain('$ARGUMENTS')
    const agent = fs.readFileSync(path.join(dir, '.agents/agents/reviewer.md'), 'utf8')
    expect(agent).toContain('subagent: true')
    expect(agent).toContain('enabledTools:')
    expect(agent).toContain('  - Read')
    expect(agent).toContain('inheritMcp: false')
    // agy's invoke_subagent declares {Subagents: [{TypeName, Role, Prompt}]}
    // (jsonschema tags of the agy 1.5 binary): every entry must be configured.
    const invoke = (...types: string[]) => ({
      name: 'invoke_subagent',
      args: { Subagents: types.map((TypeName) => ({ TypeName, Role: 'Code Reviewer', Prompt: 'Review' })) },
    })
    expect(configuredAntigravityAgentTool(dir, invoke('reviewer'))).toBe(true)
    expect(configuredAntigravityAgentTool(dir, invoke('reviewer', 'reviewer'))).toBe(true)
    expect(configuredAntigravityAgentTool(dir, invoke('unknown'))).toBe(false)
    expect(configuredAntigravityAgentTool(dir, invoke('reviewer', 'unknown'))).toBe(false)
    expect(configuredAntigravityAgentTool(dir, invoke())).toBe(false)
    // The transcript form: each argument value JSON-encoded.
    const encoded = { name: 'invoke_subagent', args: { Subagents: JSON.stringify(invoke('reviewer').args.Subagents) } }
    expect(configuredAntigravityAgentTool(dir, encoded)).toBe(true)
    expect(configuredAntigravityAgentTool(dir, { name: 'run_command', args: { CommandLine: 'ls' } })).toBe(false)
    const rule = fs.readFileSync(path.join(dir, '.agents/rules/style.md'), 'utf8')
    expect(rule).toContain('trigger: glob')
    expect(rule).toContain('/workspace/src/**')
    expect(capability?.reloadSkillsCommand).toBe('/skills reload')
    fs.rmSync(path.join(state.root, 'alice/project/skills'), { recursive: true })
    fs.rmSync(path.join(state.root, 'alice/user/commands'), { recursive: true })
    await capability?.refresh({
      settingsDir: dir,
      bearerHash: 'alice',
      cwd: '/workspace',
      mcpEndpoint: { id: 'endpoint', token: 'secret' },
    } as never)
    expect(fs.readFileSync(path.join(dir, '.agents/skills/review/SKILL.md'), 'utf8')).toContain(
      'Review the user request.',
    )
    expect(fs.existsSync(path.join(dir, '.agents/skills/team-check'))).toBe(false)
    const other = path.join(state.root, 'other-session')
    await capability?.refresh({ settingsDir: other, bearerHash: 'bob', cwd: '/workspace' } as never)
    expect(fs.existsSync(path.join(other, '.agents/skills/review'))).toBe(false)
  })
})
