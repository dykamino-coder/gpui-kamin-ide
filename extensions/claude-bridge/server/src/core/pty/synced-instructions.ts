// The user's synced CLAUDE.md / AGENTS.md as one text for an engine that takes
// them in its instructions. A Claude session gets them in its session CLAUDE.md
// (applySyncData); an engine whose working directory is the session settings
// dir reads neither that file nor the synced copies, so they travel in its
// instructions, with the same files and precedence: the user's CLAUDE.md, else
// AGENTS.md; the project's CLAUDE.md pair, else its AGENTS.md pair. An engine
// without rule files of its own gets `rules/*.md` here too: each owner's rules
// after that owner's instructions, the project's last. Of a rule for certain
// files only its name and paths are here, on every engine to which tool-rules.ts
// brings its text.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import fs from 'fs'
import path from 'path'
import { warnLog } from '../logging'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import { syncedRules, type RuleFile } from './rule-files'

function block(title: string, content: string | undefined): string[] {
  const text = content?.trim()
  return text ? [`# ${title}\n\n${text}`] : []
}

function read(file: string): string | undefined {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : undefined
}

/** CLAUDE.md when it exists (even empty), else AGENTS.md: pickInstructionFile's rule. */
function primaryOrFallback(dir: string): string | undefined {
  const claude = path.join(dir, 'CLAUDE.md')
  return fs.existsSync(claude) ? read(claude) : read(path.join(dir, 'AGENTS.md'))
}

const TITLES = { user: 'User Rule', project: 'Project Rule', plugin: 'Plugin Rule' } as const

function ruleBlocks(rules: readonly RuleFile[], owner: RuleFile['owner']): string[] {
  return rules
    .filter((rule) => rule.owner === owner && !rule.patterns.length)
    .flatMap((rule) => block(`${TITLES[owner]} (synced, rules/${rule.name})`, rule.text))
}

/** Tells the model of these rules beforehand, so that it takes their text in a tool's result for the person's. */
function rulesForFiles(rules: readonly RuleFile[]): string[] {
  const listed = rules
    .filter((rule) => rule.patterns.length)
    .map(
      (rule) => `- ${rule.owner}, rules/${rule.name}: ${rule.patterns.map((pattern) => `\`${pattern}\``).join(', ')}`,
    )
  if (!listed.length) return []
  return block(
    'Rules for certain files (synced)',
    `These rules of the user, project and enabled plugins apply only to files that match their paths. When a tool reads or changes such a file, Bridge adds the text of the rule at the end of the tool result, under "Rule for this file". Follow it like the instructions above.\n\n${listed.join('\n')}`,
  )
}

/** The rules for certain files as a part of a session's CLAUDE.md; '' when there are none. */
export function fileRulesNotice(tokenHash: string, userCwd: string | undefined): string {
  return rulesForFiles(syncedRules(tokenHash, userCwd)).join('')
}

export function syncedInstructions(
  tokenHash: string | undefined,
  userCwd: string | undefined,
  engine?: AgentEngineId,
): string {
  if (!tokenHash) return ''
  try {
    const ways = capabilitiesOf(engine)
    const inFull = ways?.ruleFiles === 'instructions'
    const forFiles = ways?.fileRules === 'tool-result'
    const all = inFull || forFiles ? syncedRules(tokenHash, userCwd) : []
    const rules = inFull ? all : []
    const parts = block('User Instructions (synced)', primaryOrFallback(getUserSyncDir(tokenHash)))
    parts.push(...ruleBlocks(rules, 'user'))
    if (userCwd) {
      const projDir = getProjectSyncDir(tokenHash, userCwd)
      const hasClaudeMd =
        fs.existsSync(path.join(projDir, 'CLAUDE.md')) || fs.existsSync(path.join(projDir, '.claude', 'CLAUDE.md'))
      const name = hasClaudeMd ? 'CLAUDE.md' : 'AGENTS.md'
      parts.push(...block('Project Instructions (synced)', read(path.join(projDir, name))))
      parts.push(...block('Project Instructions (synced, .claude)', read(path.join(projDir, '.claude', name))))
    }
    parts.push(...ruleBlocks(rules, 'project'), ...ruleBlocks(rules, 'plugin'), ...(forFiles ? rulesForFiles(all) : []))
    return parts.join('\n\n')
  } catch (err) {
    // As for a Claude session: unreadable sync data never blocks the chat.
    warnLog('[sync] Synced instructions unavailable for a chat', { error: String(err) })
    return ''
  }
}
