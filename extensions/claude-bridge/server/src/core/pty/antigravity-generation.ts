import fs from 'node:fs'
import path from 'node:path'
import { prepareAntigravityHooks } from '../hooks/antigravity-hooks'
import { queueConfigurationNotice } from '../hooks/hook-notices'
import type { PtySession } from '../types/pty'
import { convertComponents, type AgentSource } from './antigravity-convert'
import { skillDeclaration, type Metadata } from './antigravity-declarations'
import { EngineConfigurationError } from './engine-driver'
import { sessionToolCatalog } from './mcp-session-catalog'
import { sessionInstructions } from './session-instructions'
import { replaceSkillsOverlay } from './skills-snapshot'
import { userConfigSnapshot, type UserConfigRoots } from './user-config-snapshot'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Converts the uploaded configuration into a new directory; nothing reads it before it is published. */
export function prepareGeneration(session: PtySession, roots?: UserConfigRoots) {
  try {
    return prepareGenerationFiles(session, roots)
  } catch (error) {
    throw new EngineConfigurationError(errorText(error))
  }
}

export function availableAgentTools(session: PtySession): string[] {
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
  const agents: AgentSource[] = []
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
    convertComponents(
      workspace,
      path.join(workspace, 'commands'),
      availableTools,
      session.mcpEndpoint,
      cwd,
      agents,
      reject,
    )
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
          if (!isRecord(manifest)) throw new Error('Invalid synced plugin manifest')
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
        for (const component of ['skills', 'agents', 'commands'])
          replaceSkillsOverlay(
            path.join(target, component),
            path.join(source, component),
            undefined,
            (file, error) => {
              if (session.id) queueConfigurationNotice(session, file, error)
            },
            component === 'skills' ? skillDeclaration : undefined,
          )
        convertComponents(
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
