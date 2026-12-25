import fs from 'node:fs'
import path from 'node:path'
import { config as serverConfig } from '../config'
import type { PtySession } from '../types/pty'
import { antigravityAgentTools } from './antigravity-agent'
import {
  declaration,
  description,
  markdown,
  skillDeclaration,
  writeDeclaration,
  type Metadata,
} from './antigravity-declarations'
import { antigravityName } from './antigravity-names'
import { walk } from './antigravity-publication'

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

/** An agent of the user or a plugin as it was uploaded, for a later conversion with other tools. */
export interface AgentSource {
  file: string
  relative: string
  source: string
}

export function convertAgent(
  file: string,
  relative: string,
  source: string,
  availableTools: string[],
  endpoint: PtySession['mcpEndpoint'],
): void {
  if (!relative.endsWith('.md')) return
  const { meta, body } = markdown(source, file)
  const name = typeof meta.name === 'string' ? meta.name : antigravityName(relative)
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
  writeDeclaration(file, declaration(native, body))
}

/** Turns one tree of Claude Code components into what agy reads. */
export function convertComponents(
  root: string,
  commands: string,
  availableTools: string[],
  endpoint: PtySession['mcpEndpoint'],
  cwd: string,
  agents: AgentSource[],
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
      const name = antigravityName(relative)
      const target = path.join(skills, name, 'SKILL.md')
      if (fs.existsSync(target)) throw new Error(`Duplicate Antigravity skill: ${name}`)
      const content = skillDeclaration(file, name)
      fs.rmSync(file)
      writeDeclaration(target, content)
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
      const name = antigravityName(relative)
      const target = path.join(root, 'skills', name, 'SKILL.md')
      if (fs.existsSync(target)) throw new Error(`Command and skill share the Antigravity name: ${name}`)
      writeDeclaration(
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
      writeDeclaration(file, declaration(native, body))
      if (patterns.length) conditionalRules.push({ patterns, body })
    }),
  )
  fs.writeFileSync(path.join(root, 'bridge-conditional-rules.json'), JSON.stringify(conditionalRules))
}
