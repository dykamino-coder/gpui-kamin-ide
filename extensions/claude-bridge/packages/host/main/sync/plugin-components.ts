import fs from 'fs'
import os from 'os'
import path from 'path'
import { substituteUserConfig } from '../plugins/options'
import { readText, safeResolve, walkFiles } from './plugin-files'

function annotateWithHostPath(content: string, absHostPath: string): string {
  const marker = '<!-- bridge-sync -->'
  if (content.includes(marker)) return content
  return `${content}\n\n---\n${marker}\n**Bridge sync note:** This plugin file is loaded by the remote Claude CLI, but its original files live on the user's machine at:\n\n\`\`\`\n${absHostPath}\n\`\`\`\n\nResolve sibling scripts, references, and assets from that original host path. File tools and Bash execute on the user's machine.\n`
}

export function mergeNonSensitivePluginOptions(
  manifest: Record<string, any>,
  savedOptions: unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(manifest?.userConfig ?? {})) {
    if (spec && typeof spec === 'object' && (spec as any).sensitive !== true && 'default' in spec) {
      out[key] = (spec as { default: unknown }).default
    }
  }
  if (savedOptions && typeof savedOptions === 'object' && !Array.isArray(savedOptions)) {
    for (const [key, value] of Object.entries(savedOptions)) {
      const spec = manifest?.userConfig?.[key]
      // Old Claude builds could leave a plaintext shadow of a sensitive
      // option in settings.json. Never materialize that value into remote
      // skill/agent/command content; only declared non-sensitive options are
      // eligible for content substitution.
      if (spec && typeof spec === 'object' && spec.sensitive !== true) out[key] = value
    }
  }
  return out
}

export function loadNonSensitiveOptions(pluginId: string, manifest: Record<string, any>): Record<string, unknown> {
  let savedOptions: unknown = null
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf-8'))
    savedOptions = settings?.pluginConfigs?.[pluginId]?.options
  } catch {
    /* no saved values */
  }
  return mergeNonSensitivePluginOptions(manifest, savedOptions)
}

function substituteContent(
  content: string,
  sourcePath: string,
  pluginRoot: string,
  options: Record<string, unknown>,
): string {
  let out = substituteUserConfig(content, options)
  out = out.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginRoot)
  return annotateWithHostPath(out, sourcePath)
}

type ComponentKind = 'skills' | 'agents' | 'commands' | 'workflows' | 'outputStyles' | 'themes' | 'rules'

export async function collectComponentFiles(
  pluginRoot: string,
  refs: string[],
  kind: ComponentKind,
  options: Record<string, unknown>,
  componentSources: Record<string, string> = {},
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const sourceSeen = new Set<string>()

  const accept = (filePath: string): boolean => {
    const lower = path.basename(filePath).toLowerCase()
    if (kind === 'skills') return lower === 'skill.md'
    if (kind === 'themes') return lower.endsWith('.json')
    if (kind === 'workflows') return /\.(?:c|m)?js$/.test(lower)
    return lower.endsWith('.md')
  }

  for (const ref of refs) {
    const source = safeResolve(pluginRoot, ref)
    if (!source) continue
    let stat: fs.Stats
    try {
      stat = await fs.promises.stat(source)
    } catch {
      continue
    }
    const files = stat.isDirectory() ? await walkFiles(source, accept) : stat.isFile() && accept(source) ? [source] : []

    for (const filePath of files) {
      const canonical = path.resolve(filePath)
      if (sourceSeen.has(canonical)) continue
      sourceSeen.add(canonical)

      let rel: string
      if (stat.isDirectory()) {
        rel = path.relative(source, filePath)
        // A custom skill path may point directly at a directory containing a
        // root SKILL.md. Give it a stable skill directory in the proxy plugin.
        if (kind === 'skills' && !rel.includes(path.sep)) {
          rel = path.join(path.basename(source), rel)
        }
      } else if (kind === 'skills') {
        rel = path.join(path.basename(path.dirname(filePath)), path.basename(filePath))
      } else {
        rel = path.basename(filePath)
      }
      rel = rel.split(path.sep).join('/')
      if (!rel || rel.startsWith('../')) continue
      if (out[rel] !== undefined) {
        rel = `${path.basename(path.dirname(filePath))}--${rel}`
      }

      const raw = await readText(filePath, true)
      if (raw === undefined) continue
      componentSources[`${kind}/${rel}`] = filePath
      out[rel] = kind === 'themes' || kind === 'workflows' ? raw : substituteContent(raw, filePath, pluginRoot, options)
    }
  }
  return out
}

/** The menu also accepts named inline/source command declarations. Publish the same
 *  names and retain the host path for the normal Read permission decision. */
export async function addDeclaredCommands(
  pluginRoot: string,
  manifest: Record<string, unknown>,
  options: Record<string, unknown>,
  commands: Record<string, string>,
  componentSources: Record<string, string>,
): Promise<void> {
  // Same normalization as the menu: one object, or objects inside an array of declarations.
  const declarations = (Array.isArray(manifest.commands) ? manifest.commands : [manifest.commands]).filter(
    (item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item),
  )
  for (const declaration of declarations) {
    for (const [name, value] of Object.entries(declaration)) {
      if (!/^[\w-]+(?:\/[\w-]+)*$/.test(name) || !value || typeof value !== 'object') continue
      const meta = value as Record<string, unknown>
      const source = typeof meta.source === 'string' ? safeResolve(pluginRoot, meta.source) : undefined
      if (typeof meta.source === 'string' && !source) continue
      const raw = source ? await readText(source) : typeof meta.content === 'string' ? meta.content : undefined
      if (raw === undefined) continue
      const file = `${name}.md`
      const declaredIn = source ?? path.join(pluginRoot, '.claude-plugin/plugin.json')
      commands[file] = substituteContent(raw, declaredIn, pluginRoot, options)
      componentSources[`commands/${file}`] = declaredIn
    }
  }
}
