// The skills and commands a chat in a folder can use: the project's, the
// person's and those of the enabled plugins.
import path from 'node:path'
import type { SkillItem } from '@kamin/bridge-contracts/skill-item'
import { catalogRows, readCatalogText } from '../ipc/catalog-read'
import type { SkillRoots } from '../ipc/skill-files'
import { firstBodyLine } from '../frontmatter'
import { pluginIcon, skillIcon } from '../catalog-icons/registry'
import { PluginScan } from '../plugins/scan'
import { pluginSkillRefs, readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins, type InstalledPlugin } from '../plugins/enabled'
import { declarations, declaredEntries, declaredPaths, entryText, stated } from './declared'
import { frontmatterFields } from '../frontmatter'
import { present } from './declared'
import { commandFiles, isSkillFile, skillFilesBelow, skillFolders } from './folders'
import { switchedOff } from './switched-off'

/** A skill or a command with its place. */
export interface SkillRow {
  item: SkillItem
  kind: 'skill' | 'command'
  /** Its folder or, for a command, its path below the folder of commands. */
  place: string
  /** False: only the agent calls it. */
  invocable: boolean
}

interface SkillText {
  path: string
  fileName: string
  source: string
  content: string
  /** A command is called by its place, whatever its front matter says. */
  command?: string
}

function parseSkill({ path: file, fileName, source, content, command }: SkillText): SkillRow {
  const fields = frontmatterFields(content)
  const given = fields.text('name')?.trim()
  const item: SkillItem = present({
    name: command ?? (given || fileName.replace(/\.md$/i, '')),
    fileName,
    description: fields.text('description') ?? firstBodyLine(content, fileName),
    path: file,
    source,
    canDelete: source === 'project' || (source === 'user' && command === undefined),
    displayName: given || undefined,
    argumentHint: fields.text('argument-hint', 'argumentHint'),
    shell: fields.text('shell'),
    version: fields.text('version'),
    whenToUse: fields.text('when_to_use', 'whenToUse'),
    disableModelInvocation: fields.flag('disable-model-invocation', 'disableModelInvocation'),
  })
  return {
    item, kind: command === undefined ? 'skill' : 'command', place: command ?? fileName,
    invocable: fields.flag('user-invocable', 'userInvocable') !== false,
  }
}

async function rowsOf<T>(items: readonly T[], read: (item: T) => Promise<SkillRow | null>): Promise<SkillRow[]> {
  return (await Promise.all(items.map(read))).filter((row) => row !== null)
}

const readSkills = (files: readonly string[], source: string) =>
  rowsOf(files, async (file) => {
    const content = await readCatalogText(file)
    return content === null ? null : parseSkill({ path: file, fileName: path.basename(path.dirname(file)), source, content })
  })

const readCommands = (files: readonly { name: string; path: string }[], source: string) =>
  rowsOf(files, async ({ name, path: file }) => {
    const content = await readCatalogText(file)
    return content === null ? null : parseSkill({ path: file, fileName: path.basename(file), source, content, command: name })
  })

async function ownSkills(folder: string, source: string, pictured: boolean): Promise<SkillRow[]> {
  const artwork = pictured ? new Set<string>() : undefined
  const [skills, commands] = await Promise.all([
    skillFolders(path.join(folder, 'skills'), artwork).then((files) => readSkills(files, source)),
    commandFiles(path.join(folder, 'commands')).then((files) => readCommands(files, source)),
  ])
  if (artwork) attachIcons(skills, folder, artwork)
  return [...skills, ...commands]
}

/** Commands named in the manifest replace the plugin's own folder of them. */
async function pluginCommands(root: string, field: unknown, source: string): Promise<SkillRow[]> {
  if (field === undefined) return readCommands(await commandFiles(path.join(root, 'commands')), source)
  const items = declarations(field)
  const files = new Map<string, string>()
  for (const { path: at, folder } of await declaredPaths(root, items)) {
    const found = folder ? await commandFiles(at) : [{ name: path.basename(at, '.md'), path: at }]
    for (const file of found) if (!files.has(file.path)) files.set(file.path, file.name)
  }
  const named = await rowsOf(declaredEntries(root, items), async (entry) => {
    const content = await entryText(entry)
    if (content === null) return null
    const file = entry.source ?? path.join(root, `${entry.name}.md`)
    const row = parseSkill({ path: file, fileName: path.basename(file), source, content, command: entry.name })
    const said = { description: 'description', argumentHint: 'argument-hint', shell: 'shell', version: 'version' }
    return { ...row, item: { ...row.item, ...stated(entry.meta, said) } }
  })
  return [...(await readCommands([...files].map(([file, name]) => ({ name, path: file })), source)), ...named]
}

function attachIcons(rows: SkillRow[], root: string, artwork: Set<string>) {
  for (const { item } of rows) {
    if (artwork.has(path.dirname(item.path))) item.iconKey = skillIcon(item.path, root)
  }
}

async function pluginSkills(scan: PluginScan, pictured: boolean, { name, marketplace, installPath: root }: InstalledPlugin): Promise<SkillRow[]> {
  const manifest = await readEffectivePluginManifest(root, name, marketplace, scan)
  const source = `plugin:${name}`
  const files = new Set<string>()
  const artwork = pictured ? new Set<string>() : undefined
  for (const { path: at, folder } of await declaredPaths(root, await pluginSkillRefs(root, manifest))) {
    if (!folder) artwork?.add(path.dirname(at))
    for (const file of folder ? await skillFilesBelow(at, artwork) : [at]) if (isSkillFile(file)) files.add(file)
  }
  const [commands, skills] = await Promise.all([
    pluginCommands(root, manifest.commands, source),
    readSkills([...files], source),
  ])
  const rows = [...commands, ...skills]
  if (artwork && rows.length) {
    const key = await pluginIcon(root, manifest.icon)
    attachIcons(skills, root, artwork)
    if (key) for (const { item } of rows) item.pluginIconKey = key
  }
  return rows
}

/** Every skill and command there is, also those only the agent calls. */
export async function scanSkillRows(cwd: string | null, roots: SkillRoots, view?: 'settings'): Promise<SkillRow[]> {
  const pictured = view === 'settings'
  const scan = new PluginScan()
  const [project, user, plugins] = await Promise.all([
    roots.projectClaudeDir ? ownSkills(roots.projectClaudeDir, 'project', pictured) : [],
    ownSkills(roots.userDir, 'user', pictured),
    listEnabledInstalledPlugins({ cwd: cwd ?? undefined }, scan)
      .then(installed => catalogRows(installed, plugin => pluginSkills(scan, pictured, plugin))),
  ])
  return [...project, ...user, ...plugins.flat()]
}

/** Those a person can call. */
export async function scanSkills(cwd: string | null, roots: SkillRoots, view?: 'settings'): Promise<SkillItem[]> {
  const off = switchedOff()
  return (await scanSkillRows(cwd, roots, view))
    .filter(({ item, kind, place, invocable }) => invocable && !(item.source === 'user' && off.has(`${kind}/${place}`)))
    .map(({ item }) => item)
}
