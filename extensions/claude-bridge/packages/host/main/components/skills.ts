// The skills and commands a chat in a folder can use: the project's, the
// person's and those of the enabled plugins.
import path from 'node:path'
import type { SkillItem } from '@kamin/bridge-contracts/skill-item'
import { readCatalogText } from '../ipc/catalog-read'
import { firstBodyLine } from '../frontmatter'
import { pluginSkillRefs, readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins, type InstalledPlugin } from '../plugins/enabled'
import { declarations, declaredEntries, declaredPaths, entryText, stated } from './declared'
import { frontmatterFields } from '../frontmatter'
import { present } from './declared'
import { commandFiles, isSkillFile, skillFilesBelow, skillFolders } from './folders'
import { ownedRows, userComponents } from './user-components'

interface SkillText {
  path: string
  fileName: string
  source: string
  content: string
  /** A command is called by its place, whatever its front matter says. */
  command?: string
}

function parseSkill({ path: file, fileName, source, content, command }: SkillText): SkillItem | null {
  const fields = frontmatterFields(content)
  if (fields.flag('user-invocable', 'userInvocable') === false) return null
  const given = fields.text('name')?.trim()
  return present({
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
}

async function rowsOf<T>(items: readonly T[], read: (item: T) => Promise<SkillItem | null>): Promise<SkillItem[]> {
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

const skillsIn = async (dir: string, source: string) => readSkills(await skillFolders(dir), source)
const commandsIn = async (dir: string, source: string) => readCommands(await commandFiles(dir), source)

async function projectSkills(claudeDir: string): Promise<SkillItem[]> {
  const found = [skillsIn(path.join(claudeDir, 'skills'), 'project'), commandsIn(path.join(claudeDir, 'commands'), 'project')]
  return (await Promise.all(found)).flat()
}

async function userSkills(): Promise<SkillItem[]> {
  const found = (['skills', 'commands'] as const).flatMap((kind) =>
    userComponents(kind).map(async (folder) => {
      const rows = await (kind === 'skills' ? skillsIn : commandsIn)(folder.dir, 'user')
      return ownedRows(rows, folder).map((row) => (folder.from === 'bridge' ? row : { ...row, canDelete: false }))
    }),
  )
  return (await Promise.all(found)).flat()
}

/** Commands named in the manifest replace the plugin's own folder of them. */
async function pluginCommands(root: string, field: unknown, source: string): Promise<SkillItem[]> {
  if (field === undefined) return commandsIn(path.join(root, 'commands'), source)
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
    return row && { ...row, ...stated(entry.meta, said) }
  })
  return [...(await readCommands([...files].map(([file, name]) => ({ name, path: file })), source)), ...named]
}

async function pluginSkills({ name, marketplace, installPath: root }: InstalledPlugin): Promise<SkillItem[]> {
  const manifest = await readEffectivePluginManifest(root, name, marketplace)
  const source = `plugin:${name}`
  const files = new Set<string>()
  for (const { path: at, folder } of await declaredPaths(root, pluginSkillRefs(root, manifest))) {
    for (const file of folder ? await skillFilesBelow(at) : [at]) if (isSkillFile(file)) files.add(file)
  }
  const [commands, skills] = await Promise.all([
    pluginCommands(root, manifest.commands, source),
    readSkills([...files], source),
  ])
  return [...commands, ...skills]
}

/** Those of the person that are off are in the list, marked so. */
export async function scanSkills(cwd: string | null): Promise<SkillItem[]> {
  const [project, user, plugins] = await Promise.all([
    cwd ? projectSkills(path.join(cwd, '.claude')) : [],
    userSkills(),
    listEnabledInstalledPlugins({ cwd: cwd ?? undefined }).then((installed) => Promise.all(installed.map(pluginSkills))),
  ])
  return [...project, ...user, ...plugins.flat()]
}
