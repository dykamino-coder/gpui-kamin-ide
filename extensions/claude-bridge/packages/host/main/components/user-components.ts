// The person's own skills, commands, agents and rules: those in Bridge's folder
// and those of Claude Code, whose files are only read. One of Claude Code can
// be turned off here, or copied; a copy is used instead of the original.
import fs from 'node:fs'
import path from 'node:path'
import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome, claudeHome } from '../bridge-home'
import { readOwn, writeOwn } from '../own-files'
import { readPluginJson } from '../plugins/json-file'

const KINDS = ['skills', 'commands', 'agents', 'rules'] as const
export type ComponentKind = (typeof KINDS)[number]

export interface UserComponents {
  from: ExtensionSource
  dir: string
  /** Whether chats get the file at this path in `dir`; `replaced`: Bridge's own is used. */
  state(relative: string): 'on' | 'off' | 'replaced'
}

/** A skill or an agent may be a folder: all in it is one thing. */
function idOf(kind: ComponentKind, relative: string): string {
  const parts = relative.split(/[\\/]/)
  return kind === 'skills' || kind === 'agents' ? parts[0]!.replace(/\.md$/i, '') : parts.join('/')
}

/** Both folders of one kind, Bridge's own first. */
export function userComponents(kind: ComponentKind): UserComponents[] {
  const own = bridgeHome()[kind]
  const disabled: unknown = readPluginJson(bridgeHome().settings)?.disabledComponents
  const off = new Set<unknown>(Array.isArray(disabled) ? disabled : [])
  return [
    { from: 'bridge', dir: own, state: () => 'on' },
    {
      from: 'claude',
      dir: claudeHome()[kind],
      state(relative) {
        const id = idOf(kind, relative)
        if (fs.existsSync(path.join(own, id)) || fs.existsSync(path.join(own, `${id}.md`))) return 'replaced'
        return off.has(`${kind}/${id}`) ? 'off' : 'on'
      },
    },
  ]
}

/** The rows a person sees: which program each is from and whether it is off. */
export const ownedRows = <T extends { path: string }>(rows: T[], { from, dir, state }: UserComponents): T[] =>
  rows.flatMap((row) => {
    const now = state(path.relative(dir, row.path))
    return now === 'replaced' ? [] : [{ ...row, from, ...(now === 'off' ? { enabled: false } : {}) }]
  })

/** The thing of Claude Code that a listed file belongs to. */
function claudeComponent(file: string): { kind: ComponentKind; key: string; entry: string } {
  for (const kind of KINDS) {
    const relative = path.relative(claudeHome()[kind], path.resolve(file))
    if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') continue
    const entry = kind === 'skills' || kind === 'agents' ? relative.split(path.sep)[0]! : relative
    return { kind, key: `${kind}/${idOf(kind, relative)}`, entry }
  }
  throw new Error('Only a skill, command or agent of Claude Code can be turned off or copied')
}

function saveSwitch(key: string, enabled: boolean): void {
  const settings = readOwn('settings')
  const off = new Set<string>(settings.disabledComponents)
  if (enabled) off.delete(key)
  else off.add(key)
  settings.disabledComponents = [...off]
  writeOwn('settings', settings)
}

export function setComponentEnabled(file: string, enabled: boolean): void {
  const { key } = claudeComponent(file)
  if (!enabled && !fs.existsSync(file)) throw new Error('It is no longer there. Refresh the list.')
  saveSwitch(key, enabled)
}

/** Makes Bridge's own copy with all its files. The original stays off when the copy is deleted. */
export async function copyComponent(file: string): Promise<void> {
  const { kind, key, entry } = claudeComponent(file)
  const target = path.join(bridgeHome()[kind], entry)
  if (fs.existsSync(target)) throw new Error('Bridge already has its own copy. Refresh the list.')
  await fs.promises.mkdir(path.dirname(target), { recursive: true })
  // Chats never see a half of it: it gets its name when all of it is there.
  const part = await fs.promises.mkdtemp(path.join(bridgeHome().root, 'copy-'))
  try {
    await fs.promises.cp(path.join(claudeHome()[kind], entry), path.join(part, 'files'), { recursive: true, dereference: true })
    await fs.promises.rename(path.join(part, 'files'), target)
  } finally {
    await fs.promises.rm(part, { recursive: true, force: true })
  }
  saveSwitch(key, false)
}
