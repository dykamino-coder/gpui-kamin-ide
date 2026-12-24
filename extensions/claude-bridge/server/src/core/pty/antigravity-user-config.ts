import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { config as serverConfig } from '../config'
import { stringify } from 'yaml'
import { parseUserFrontmatter } from '../user-frontmatter'
import { engineDescriptor } from '../engine/engines'
import { replaceSkillsOverlay } from './skills-snapshot'
import { userConfigSnapshot } from './user-config-snapshot'
import { sessionInstructions } from './session-instructions'
import { applyGeneration, nativeReloadPending, walk } from './antigravity-publication'
import { sessionToolCatalog } from './mcp-session-catalog'
import {
  prepareAntigravityHooks,
  invalidateAntigravityHookPolicy,
  releaseAntigravityHookPolicy,
  failAntigravityHookPolicy,
} from '../hooks/antigravity-hooks'
import type { UserConfigRoots } from './user-config-snapshot'
import type { PtySession } from '../types/pty'
import type { SessionConfig } from '../types/pty'
import { projectSnapshotMissing } from '../sync/storage'
import { EngineConfigurationError } from './engine-driver'
import { queueConfigurationNotice } from '../hooks/hook-notices'
import { antigravityAgentTools } from './antigravity-agent'
import { antigravitySubagents } from './antigravity-steps'

/** A failed upload is not permission to launch against old data; sync turned off means server defaults. */
export function assertAntigravitySnapshot(config: SessionConfig): void {
  if (config.hookSyncFailed)
    throw new EngineConfigurationError('Configuration snapshot synchronization failed; retry synchronization')
  if (
    config.bearerHash &&
    config.cwd &&
    config.codexHookProtocol === 1 &&
    projectSnapshotMissing(config.bearerHash, config.cwd, 'plugins.json')
  )
    throw new EngineConfigurationError(
      'Current project configuration snapshot is missing; synchronize this project before starting Antigravity',
    )
}

export function verifyAntigravityAttach(session: PtySession, config: SessionConfig): void {
  assertAntigravitySnapshot({ ...session.launchConfig, ...config, bearerHash: session.bearerHash, cwd: session.cwd })
  if (session.bearerHash) {
    const snapshot = userConfigSnapshot(session.bearerHash, session.cwd)
    validateAntigravityUserConfiguration(session.bearerHash, session.cwd, {
      user: snapshot.user,
      project: snapshot.project,
    })
  }
}

type Metadata = Record<string, unknown>
const record = (value: unknown): value is Metadata => !!value && typeof value === 'object' && !Array.isArray(value)

function markdown(text: string, source: string): { meta: Metadata; body: string } {
  text = text.replaceAll('mcp__user-tools__', engineDescriptor('antigravity').mcpToolPrefix)
  return parseUserFrontmatter(text, source)
}

function declaration(meta: Metadata, body: string): string {
  return `---\n${stringify(meta)}---\n${body}`
}

function skillDeclaration(source: string, name: string): string {
  const { meta, body } = markdown(fs.readFileSync(source, 'utf8'), source)
  return declaration(
    {
      ...meta,
      name,
      description: description(meta, body, name),
      ...(meta['user-invocable'] === false ? { 'disable-slash-command': true } : {}),
    },
    body,
  )
}

function write(file: string, content: string): void {
  // Another component may already occupy a name on this path as a file (a
  // skill "review" without extension, a command "review"). That is a conflict
  // of these components, not a storage failure: report it as theirs.
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    let stat: fs.Stats | undefined
    try {
      stat = fs.statSync(dir)
    } catch {
      if (path.dirname(dir) === dir) break
      continue
    }
    if (!stat.isDirectory())
      throw new Error(
        `${path.basename(dir)} is already a file in this configuration; ${path.basename(file)} was not created`,
      )
    break
  }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory())
    throw new Error(`${path.basename(file)} is already a directory in this configuration`)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, content, { mode: 0o600 })
}

/** Orchestration stays native; every child tool still passes the shared relay. */
export function configuredAntigravityAgentTool(settingsDir: string, call: unknown): boolean {
  const subagents = antigravitySubagents(call)
  if (!subagents || subagents.some((agent) => agent.typeName === 'image-generator')) return false
  const names = new Set<unknown>()
  const visit = (file: string) => {
    if (file.endsWith('.md')) names.add(markdown(fs.readFileSync(file, 'utf8'), file).meta.name)
  }
  walk(path.join(settingsDir, '.agents', 'agents'), visit)
  const plugins = path.join(settingsDir, '.bridge-agy-plugins')
  if (fs.existsSync(plugins))
    for (const entry of fs.readdirSync(plugins, { withFileTypes: true }))
      if (entry.isDirectory()) walk(path.join(plugins, entry.name, 'agents'), visit)
  return subagents.every((subagent) => names.has(subagent.typeName))
}

function nameOf(relative: string): string {
  return relative
    .replace(/(?:\/SKILL|\/agent)?\.md$/i, '')
    .replaceAll('/', '-')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
}

function description(meta: Metadata, body: string, name: string): string {
  return typeof meta.description === 'string' && meta.description.trim()
    ? meta.description
    : body
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.replace(/^#+\s*/, '')
        .slice(0, 240) || name
}

function expandBraces(pattern: string, budget = { remaining: 256 }): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern)
  if (!match) {
    if (--budget.remaining < 0) throw new Error('Too many expanded rule globs; split the paths list')
    return [pattern]
  }
  const choices = match[1]!.split(',')
  if (choices.length < 2)
    throw new Error(`Unsupported rule glob: ${pattern}. Replace braces with an explicit paths list.`)
  return choices.flatMap((choice) =>
    expandBraces(pattern.slice(0, match.index) + choice + pattern.slice(match.index + match[0].length), budget),
  )
}

function convertAgent(
  file: string,
  relative: string,
  source: string,
  availableTools: string[],
  endpoint: PtySession['mcpEndpoint'],
): void {
  if (!relative.endsWith('.md')) return
  const { meta, body } = markdown(source, file)
  const name = typeof meta.name === 'string' ? meta.name : nameOf(relative)
  const allowed = antigravityAgentTools(meta, availableTools)
  // AgentFrontmatter.McpServers is a sequence of inline McpServerYaml values.
  // MCP names are not native component names in the tools field (agy 1.5.21).
  const native: Metadata = {
    name,
    description: description(meta, body, name),
    subagent: true,
    mainAgent: false,
    tools: [],
    excludeDefaultComponents: true,
    inheritMcp: false,
    mcpServers:
      endpoint && allowed.length
        ? [
            {
              name: 'bridge',
              serverUrl: `http://127.0.0.1:${serverConfig.port}/mcp/${endpoint.id}`,
              headers: { Authorization: `Bearer ${endpoint.token}` },
              enabledTools: allowed,
              tools: Object.fromEntries(allowed.map((tool) => [tool, { eager: true }])),
            },
          ]
        : [],
  }
  write(file, declaration(native, body))
}

function convert(
  root: string,
  commands: string,
  availableTools: string[],
  endpoint: PtySession['mcpEndpoint'],
  cwd: string,
  agents: { file: string; relative: string; source: string }[],
  reject: (file: string, error: unknown) => void,
): void {
  const component = (visit: (file: string, relative: string) => void) => (file: string, relative: string) => {
    try {
      visit(file, relative)
    } catch (error) {
      // Conversion errors describe one declaration. Publication/storage errors
      // still fail atomically; they are not evidence of a bad user component.
      if ((error as NodeJS.ErrnoException).syscall) throw error
      fs.rmSync(file, { force: true })
      reject(file, error)
    }
  }
  // agy 1.5.21's embedded migration guide: commands become invocable skills;
  // skills require name + description, agents subagent/mainAgent, rules trigger.
  // Nested declarations are already in native form. Only flat skills need
  // resolving against the merged tree, including project overrides.
  const skills = path.join(root, 'skills')
  if (fs.existsSync(skills)) {
    const convertFlat = component((file, relative) => {
      const name = nameOf(relative)
      const target = path.join(skills, name, 'SKILL.md')
      if (fs.existsSync(target)) throw new Error(`Duplicate Antigravity skill: ${name}`)
      const content = skillDeclaration(file, name)
      fs.rmSync(file)
      write(target, content)
    })
    for (const entry of fs.readdirSync(skills, { withFileTypes: true })) {
      if (entry.isFile() && /\.md$/i.test(entry.name)) convertFlat(path.join(skills, entry.name), entry.name)
    }
  }
  walk(
    commands,
    component((file, relative) => {
      if (!relative.endsWith('.md')) return
      const { meta, body } = markdown(fs.readFileSync(file, 'utf8'), file)
      const name = nameOf(relative)
      const target = path.join(root, 'skills', name, 'SKILL.md')
      if (fs.existsSync(target)) throw new Error(`Command and skill share the Antigravity name: ${name}`)
      write(
        target,
        declaration(
          { name, description: description(meta, body, name) },
          `Apply this command to the user's arguments as Claude Code does: $ARGUMENTS is the complete argument string; split it like a shell line (quotes group words and are dropped), then $0, $1, etc. and $ARGUMENTS[0], $ARGUMENTS[1], etc. are the arguments counting from zero.\n\n${body}`,
        ),
      )
    }),
  )
  walk(
    path.join(root, 'agents'),
    component((file, relative) => {
      const source = fs.readFileSync(file, 'utf8')
      convertAgent(file, relative, source, availableTools, endpoint)
      agents.push({ file, relative, source })
    }),
  )
  const conditionalRules: { patterns: string[]; body: string }[] = []
  walk(
    path.join(root, 'rules'),
    component((file) => {
      if (!file.endsWith('.md')) return
      const { meta, body } = markdown(fs.readFileSync(file, 'utf8'), file)
      const paths = typeof meta.paths === 'string' ? [meta.paths] : Array.isArray(meta.paths) ? meta.paths : []
      const patterns = paths
        .filter((item): item is string => typeof item === 'string')
        .flatMap((pattern) => expandBraces(pattern))
        .map((item) => {
          const normalized = item.replaceAll('\\', '/')
          if (normalized.startsWith('/') || /^[a-z]:\//i.test(normalized)) return normalized
          return `${cwd.replaceAll('\\', '/').replace(/\/$/, '')}/${normalized}`
        })
      const native = patterns.length ? { trigger: 'glob', globs: patterns.join(',') } : { trigger: 'always_on' }
      if (Buffer.byteLength(body, 'utf8') > 24_000)
        throw new Error('Antigravity rules are limited to 24000 bytes per file; split the rule')
      write(file, declaration(native, body))
      if (patterns.length) conditionalRules.push({ patterns, body })
    }),
  )
  fs.writeFileSync(path.join(root, 'bridge-conditional-rules.json'), JSON.stringify(conditionalRules))
}

function prepareGeneration(session: PtySession, roots?: UserConfigRoots) {
  try {
    return prepareGenerationFiles(session, roots)
  } catch (error) {
    throw new EngineConfigurationError(error instanceof Error ? error.message : String(error))
  }
}

function availableAgentTools(session: PtySession): string[] {
  return sessionToolCatalog({
    registeredTools: session.registeredTools ?? session.launchConfig?.carryRegistrations?.registeredTools ?? [],
    host: session.host ?? session.launchConfig?.host,
    engine: 'antigravity',
  }).tools.map((tool) => tool.name)
}

function prepareGenerationFiles(session: PtySession, roots?: UserConfigRoots) {
  const { settingsDir, bearerHash, cwd } = session
  if (!bearerHash) throw new Error('Configuration snapshot requires an owner')
  const snapshot = userConfigSnapshot(bearerHash, cwd, roots)
  const hooks = prepareAntigravityHooks(bearerHash, cwd, roots)
  const availableTools = availableAgentTools(session)
  const agents: { file: string; relative: string; source: string }[] = []
  fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
  const stage = fs.mkdtempSync(path.join(settingsDir, '.agy-config-'))
  try {
    const workspace = path.join(stage, 'workspace')
    fs.mkdirSync(workspace)
    for (const component of ['skills', 'agents', 'commands', 'rules'])
      snapshot.overlay(
        path.join(workspace, component),
        component,
        (source, error) => {
          if (session.id) queueConfigurationNotice(session, source, error)
        },
        component === 'skills' ? skillDeclaration : undefined,
      )
    const workspaceSource = (file: string) => {
      const relative = path.relative(workspace, file)
      const project = snapshot.project && path.join(snapshot.project, relative)
      return project && fs.existsSync(project) ? project : path.join(snapshot.user, relative)
    }
    const reject = (file: string, error: unknown) => {
      if (session.id) queueConfigurationNotice(session, workspaceSource(file), error)
    }
    convert(workspace, path.join(workspace, 'commands'), availableTools, session.mcpEndpoint, cwd, agents, reject)
    const plugins = snapshot.pluginRoot
    const pluginStage = path.join(workspace, 'plugins')
    if (fs.existsSync(plugins)) {
      for (const entry of fs.readdirSync(plugins, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const source = path.join(plugins, entry.name)
        const manifestFile = path.join(source, '.claude-plugin/plugin.json')
        let manifest: unknown
        try {
          manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
          if (!record(manifest)) throw new Error('Invalid synced plugin manifest')
          // agy namespaces slash commands by directory basename, not manifest.name.
          if (typeof manifest.name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(manifest.name))
            throw new Error('Invalid Antigravity plugin name')
          const target = path.join(pluginStage, manifest.name)
          if (fs.existsSync(target)) throw new Error(`Duplicate Antigravity plugin name: ${manifest.name}`)
        } catch (error) {
          if (session.id) queueConfigurationNotice(session, manifestFile, error)
          continue
        }
        // Validated above, before creating any part of this plugin generation.
        const plugin = manifest as Metadata & { name: string }
        const target = path.join(pluginStage, plugin.name)
        fs.mkdirSync(target, { recursive: true })
        fs.writeFileSync(
          path.join(target, 'plugin.json'),
          JSON.stringify({
            name: plugin.name,
            version: plugin.version || '0.0.0',
            description: plugin.description,
          }),
        )
        for (const component of ['skills', 'agents', 'commands', 'rules'])
          replaceSkillsOverlay(
            path.join(target, component),
            path.join(source, component),
            undefined,
            (file, error) => {
              if (session.id) queueConfigurationNotice(session, file, error)
            },
            component === 'skills' ? skillDeclaration : undefined,
          )
        convert(
          target,
          path.join(target, 'commands'),
          availableTools,
          session.mcpEndpoint,
          cwd,
          agents,
          (file, error) => {
            if (session.id) queueConfigurationNotice(session, path.join(source, path.relative(target, file)), error)
          },
        )
      }
    }
    fs.writeFileSync(
      path.join(workspace, 'plugins.json'),
      JSON.stringify({
        entries: fs.existsSync(pluginStage)
          ? fs.readdirSync(pluginStage).map((name) => ({ path: path.join(settingsDir, '.agents', 'plugins', name) }))
          : [],
      }),
    )
    if (session.launchConfig)
      fs.writeFileSync(path.join(workspace, 'GEMINI.md'), sessionInstructions(session.launchConfig, 'antigravity'), {
        mode: 0o600,
      })
    return { stage, workspace, hooks, agents }
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw error
  }
}

export function validateAntigravityUserConfiguration(tokenHash: string, cwd: string, roots: UserConfigRoots): void {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-config-validation-'))
  try {
    prepareGeneration({ settingsDir: temporary, bearerHash: tokenHash, cwd } as PtySession, roots)
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
}

/** GEMINI.md for a launch that has no published generation yet. Once a
 *  generation is published, GEMINI.md is its alias (a symlink into the
 *  immutable workspace): writing through it would change a published
 *  generation behind its fingerprint, so only prepare/apply replaces it. A wake
 *  or restart that reuses the directory gets its instructions (an edited Base
 *  Prompt included) from the next generation its launch publishes. */
export function writeLaunchInstructions(settingsDir: string, config: SessionConfig): void {
  const file = path.join(settingsDir, 'GEMINI.md')
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return
  } catch {
    // Absent: the first launch in this directory.
  }
  fs.writeFileSync(file, sessionInstructions(config, 'antigravity'), { mode: 0o600 })
}

/** Called at launch or at the idle maintenance boundary, never during a turn. */
export function refreshAntigravityUserConfiguration(session: PtySession): boolean {
  if (!session.bearerHash) return false
  const prepared = prepareAntigravityUserConfiguration(session)
  try {
    return prepared.apply()
  } finally {
    prepared.dispose()
  }
}

type Generation = { key?: string; fingerprint?: string }
const generations = new WeakMap<PtySession, Generation>()

// The user and project uploads can describe the same merged snapshot.
// Include session-specific inputs to the generated instructions and agents.
// Keep only a digest, never a second copy of the MCP credentials or prompt.
function generationKey(session: PtySession, revision: string, tools = availableAgentTools(session)) {
  const { bearerHash, cwd, settingsDir, launchConfig, mcpEndpoint } = session
  const instructions = launchConfig && sessionInstructions(launchConfig, 'antigravity')
  const inputs = [bearerHash, cwd, settingsDir, revision, instructions, tools, mcpEndpoint, serverConfig.port]
  return crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}

export function prepareSyncedAntigravityConfiguration(session: PtySession, revision?: string) {
  if (!revision) return prepareAntigravityUserConfiguration(session)
  const key = generationKey(session, revision)
  const current = generations.get(session)
  if (current?.key === key) {
    if (!current.fingerprint) return // already queued, including its pending hook policy
    const marker = path.join(session.settingsDir, '.agents', '.bridge-config-revision')
    if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === current.fingerprint) return
  }
  return prepareAntigravityUserConfiguration(session, { revision, key })
}

/** Own the immutable generation until it is applied, replaced, or cancelled. */
export function prepareAntigravityUserConfiguration(session: PtySession, sync?: { revision: string; key: string }) {
  const prepared = prepareGeneration(session)
  const owner: Generation = { key: sync?.key }
  let active = false
  let disposed = false
  let applied = false
  let changed = false
  const publication = { fingerprint: undefined as string | undefined, cleanup: [] as string[] }
  return {
    activate() {
      if (disposed) throw new Error('Configuration generation was disposed')
      invalidateAntigravityHookPolicy(session, prepared.hooks)
      active = true
      generations.set(session, owner)
    },
    apply() {
      if (disposed) throw new Error('Configuration generation was disposed')
      if (!applied) {
        try {
          if (!active) generations.delete(session)
          delete owner.key
          // Sources belong to the accepted snapshot; inherited capabilities belong
          // to the publication boundary, after registrations received while busy.
          const tools = availableAgentTools(session)
          for (const agent of prepared.agents)
            convertAgent(agent.file, agent.relative, agent.source, tools, session.mcpEndpoint)
          // Resolve all mutable inputs before replacing the workspace pointer.
          const reusable = sync && sync.key === generationKey(session, sync.revision, tools)
          changed = applyGeneration(session, prepared, publication)
          applied = true
          if (reusable) {
            owner.key = sync.key
            owner.fingerprint = publication.fingerprint
          }
        } catch (error) {
          failAntigravityHookPolicy(session, error)
          throw error
        }
      }
      return changed || nativeReloadPending.has(session)
    },
    submitted() {
      nativeReloadPending.delete(session)
    },
    dispose() {
      if (disposed) return
      try {
        const pointer = path.join(session.settingsDir, '.agents')
        if (!fs.existsSync(pointer) || fs.realpathSync(pointer) !== prepared.workspace)
          fs.rmSync(prepared.stage, { recursive: true, force: true })
        disposed = true
        if (active && generations.get(session) === owner) {
          if (!applied || !owner.key || nativeReloadPending.has(session)) generations.delete(session)
          releaseAntigravityHookPolicy(session)
        }
      } catch (error) {
        generations.delete(session)
        failAntigravityHookPolicy(session, error)
        throw error
      }
    },
  }
}
