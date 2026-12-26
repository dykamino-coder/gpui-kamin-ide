// The files of an upload in the tree they are published from. An upload is a
// whole snapshot: what it does not name is removed, except where noted.
import fsp from 'node:fs/promises'
import path from 'node:path'
import { ALLOWED_HOOKS_FILE } from '../pty/user-config-snapshot'
import type { SyncProjectData, SyncUserData } from '@kamin/bridge-contracts/sync-types'
import { writePluginSnapshots } from './plugin-snapshots'
import { fileMapEqual } from './read-file-map'
import { writeFileMap } from './write-file-map'

export interface SkillsSnapshotUpdate {
  present: boolean
  changed: boolean
  count: number
}

/** Apply the skills wire contract without weakening partial-client compatibility:
 * omission keeps the previous snapshot; any present map, including {}, replaces it. */
export async function syncSkillsSnapshot(
  skillsDir: string,
  incoming: Record<string, string> | undefined,
  previous = skillsDir,
): Promise<SkillsSnapshotUpdate> {
  if (incoming === undefined) return { present: false, changed: false, count: 0 }
  const changed = !(await fileMapEqual(previous, incoming))
  if (changed || previous !== skillsDir) await writeFileMap(skillsDir, incoming)
  return { present: true, changed, count: Object.keys(incoming).length }
}

/** Mirror one file: absent in the upload means absent here. */
async function writeOptional(file: string, text: string | undefined): Promise<void> {
  if (text === undefined) return fsp.rm(file, { force: true })
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, text, 'utf-8')
}

/** What a user and a project publish alike. */
async function writeShared(
  root: string,
  body: SyncUserData | SyncProjectData,
  previousSkills: string,
): Promise<SkillsSnapshotUpdate> {
  await fsp.mkdir(root, { recursive: true })
  if (body.toolHookPlugins !== undefined)
    await fsp.writeFile(path.join(root, 'codex-tool-hooks.json'), JSON.stringify(body.toolHookPlugins), 'utf8')
  const skills = await syncSkillsSnapshot(path.join(root, 'skills'), body.skills, previousSkills)
  await writeFileMap(path.join(root, 'agents'), body.agents ?? {})
  await writeFileMap(path.join(root, 'commands'), body.commands ?? {})
  // Without a list of its own a project has the plugins of the user (userConfigSnapshot).
  if ('userPlugins' in body && body.userPlugins) await fsp.rm(path.join(root, 'plugins.json'), { force: true })
  else await writePluginSnapshots(root, body.plugins ?? {})
  await writeOptional(path.join(root, 'settings.json'), body.settings)
  // Both instruction files are kept; the engine of a session decides which one it reads.
  await writeOptional(path.join(root, 'CLAUDE.md'), body.claudeMd)
  await writeOptional(path.join(root, 'AGENTS.md'), body.agentsMd)
  await fsp.writeFile(
    path.join(root, '.bridge-component-sources.json'),
    JSON.stringify(body.componentSources ?? {}),
    'utf-8',
  )
  return skills
}

export async function writeUserFiles(root: string, body: SyncUserData, previousSkills: string) {
  // A client that sends no rules keeps the ones published before.
  if (body.rules !== undefined) await writeFileMap(path.join(root, 'rules'), body.rules)
  return writeShared(root, body, previousSkills)
}

export async function writeProjectFiles(root: string, body: SyncProjectData, previousSkills: string) {
  await writeFileMap(path.join(root, 'rules'), body.rules ?? {})
  await writeOptional(path.join(root, 'settings.local.json'), body.localSettings)
  await writeOptional(path.join(root, ALLOWED_HOOKS_FILE), body.allowedHooks)
  await writeOptional(path.join(root, '.claude', 'CLAUDE.md'), body.dotClaudeMd)
  await writeOptional(path.join(root, '.claude', 'AGENTS.md'), body.dotAgentsMd)
  await writeOptional(path.join(root, '.claude.json'), body.claudeJson)
  // The folder is named by a hash: the path is kept for looking it up.
  await writeOptional(path.join(root, '_projectPath.txt'), body.projectPath)
  return writeShared(root, body, previousSkills)
}
