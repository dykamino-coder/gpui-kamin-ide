// The slash commands of a ChatGPT chat (CODEX_CHAT_COMMANDS): what each does.
// They bypass paid model turns.
import { CODEX_CHAT_COMMANDS } from '@kamin/bridge-contracts/codex-chat-commands'
import { costCommand, mcpCommand, reviewCommand, skillsCommand, type CommandTarget } from '../codex/app-server-commands'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { describeSessionHooks } from '../hooks/session-hooks-list'
import { choiceFile } from './codex-choice'
import { codexModelCommand } from './codex-model-command'
import { choiceUnavailable } from './codex-bindings'
import { chooseCollaboration } from './codex-plan-offer'
import type { CodexSessionBinding } from './codex-session-binding'
import { copyChoiceRecord, copyThreadTranscript } from './codex-thread-branch'
import { discardFork, forkSharedLog } from './fork-shared-log'
import { beginCompaction, endCompaction } from './compaction-progress'
import { publishSessionTitle } from './session-io'
import { deriveSessionTitleAsync, parseRenameCommand } from './session-rename'

type CodexCommandRun = (
  binding: CodexSessionBinding,
  args: string,
  submissionId: string | undefined,
) => Promise<string | void>

/** The chat's thread and folder on its app-server (app-server-commands.ts). */
const target = ({ agent, session }: CodexSessionBinding): CommandTarget => ({
  rpc: agent.host.rpc,
  threadId: agent.conversationId(),
  cwd: session.cwd,
})

/** `/compact [instructions]` (typed, or the Compact button). Codex
 *  compaction takes no instructions. */
async function compact({ agent, session }: CodexSessionBinding): Promise<void> {
  // PreCompact before Bridge asks for it, as Claude runs it before /compact.
  void runObservedLifecycle(session, { event: 'PreCompact', trigger: 'manual' })
  const owner = {}
  try {
    await agent.compact(() => beginCompaction(session, owner, 0))
  } finally {
    endCompaction(session, owner)
  }
}

async function rename(binding: CodexSessionBinding, args: string): Promise<void> {
  const { session } = binding
  const title = parseRenameCommand(`/rename ${args}`)?.name || (await deriveSessionTitleAsync(session))
  if (!title) return
  await binding.agent.rename(title)
  publishSessionTitle(session, title, 'custom')
  const threadId = binding.agent.conversationId() ?? session.id
  binding.transcripts.journal.add({ kind: 'session.title', threadId, at: Date.now(), title, source: 'custom' })
}

/** `/branch`: codex copies the thread here (thread/fork) and the chat goes
 *  on with the copy; the original stays a conversation of this chat. */
async function branch(binding: CodexSessionBinding): Promise<string> {
  const { agent, session } = binding
  const threadId = agent.conversationId()
  // codex has nothing saved to copy before the thread's first turn.
  if (!threadId || !agent.hasTurns) return 'This chat has no ChatGPT conversation yet: send a message first.'
  binding.refuseWhileBusy()
  const { thread } = await agent.host.rpc.request<{ thread: { id: string } }>('thread/fork', { threadId })
  await copyThreadTranscript(binding.transcriptPath, threadId, thread.id)
  copyChoiceRecord((id) => choiceFile(session.settingsDir, id), threadId, thread.id)
  const shared = !!session.conversation
  // The source still owns its journal until the replacement succeeds.
  const copy = await forkSharedLog(session, thread.id, false)
  try {
    await binding.replaceThread(thread.id, copy)
  } finally {
    if (copy && session.conversation !== copy) await discardFork(copy)
  }
  if (shared) return 'Branched. Open the original conversation from chat history.'
  return `Branched: this chat now continues on a copy of the conversation. /resume ${threadId} returns to the original.`
}

/** `/resume`: the chat's own saved conversations; `/resume <id>` continues
 *  one of them in this chat (thread/resume). */
async function resume(binding: CodexSessionBinding, args: string): Promise<string | void> {
  const id = args.trim()
  const saved = binding.transcripts.saved()
  if (!id) {
    if (!saved.length) return 'This chat has no other conversations to resume.'
    return [
      'Conversations of this chat, newest first. Send /resume <id> to continue one here:',
      ...saved.map(
        (thread) =>
          `• ${thread.prompt || '(no prompt)'} — ${new Date(thread.at).toISOString().slice(0, 16).replace('T', ' ')} — /resume ${thread.id}`,
      ),
    ].join('\n')
  }
  if (id === binding.agent.conversationId()) return 'This conversation is already open.'
  if (!saved.some((thread) => thread.id === id))
    return `${id} is not one of the conversations of this chat. Send /resume to list them.`
  await binding.replaceThread(id)
}

/** `/plan [request]`: Plan collaboration mode (collaborationMode/list names
 *  it); with a request, the request goes to the thread in that mode. */
async function plan(binding: CodexSessionBinding, args: string, submissionId: string | undefined) {
  const selected = chooseCollaboration(binding.session, binding.agent, 'plan')
  if (selected === false) return choiceUnavailable
  if (selected === 'unsupported')
    return 'This ChatGPT server offers no Plan mode (collaborationMode/list does not name it).'
  const request = args.trim()
  if (request) await binding.agent.send(request, submissionId, () => binding.turnContext())
}

/** A returned text is the command's answer in the chat. */
const CODEX_COMMAND_RUNS: Readonly<Record<string, CodexCommandRun>> = {
  model: async ({ session, runtime }, args) => codexModelCommand(session, args, await runtime.models.list()),
  compact,
  rename,
  // A new thread in this chat (thread/start).
  clear: (binding) => binding.replaceThread(undefined),
  new: (binding) => binding.replaceThread(undefined),
  resume,
  plan,
  review: (binding, args) => reviewCommand(target(binding), args),
  mcp: (binding) => mcpCommand(target(binding)),
  skills: (binding) => skillsCommand(target(binding)),
  cost: (binding) => costCommand(target(binding)),
  branch,
  // The hooks Bridge runs for this ChatGPT chat.
  hooks: async ({ session }) =>
    describeSessionHooks(session.id, (hook) => hook.codexToolHook === true && !hook.antigravityHook),
  // Bridge runs codex with these features off (config-toml.ts
  // CODEX_DISABLED_FEATURES): the command says so instead of reaching the model.
  goal: () => Promise.resolve('/goal is not available in ChatGPT chats: Bridge runs codex with goals turned off.'),
  memory: () =>
    Promise.resolve(
      "/memory is not available in ChatGPT chats: Bridge runs codex with memories turned off. The chat's standing instructions are the project's AGENTS.md or CLAUDE.md and the Base Prompt.",
    ),
  plugin: () =>
    Promise.resolve(
      "/plugin is not available in ChatGPT chats: Bridge runs codex with its plugins turned off. Bridge's plugins (Customize → Plugins) apply to this chat.",
    ),
}

/** Declared commands without a run, or runs without a declaration (tests). */
export function undeclaredCodexCommands(): { declared: string[]; runs: string[] } {
  // Bridge's prompt commands are messages to the model (user-components.ts);
  // Bridge answers /help (the driver's session menu, codex-launch.ts) and
  // /status (session-io.ts showStatus) before a chat command runs.
  const declared = CODEX_CHAT_COMMANDS.filter(
    (command) => !command.prompt && command.name !== '/help' && command.name !== '/status',
  ).map((command) => command.name.slice(1))
  return {
    declared: declared.filter((name) => !CODEX_COMMAND_RUNS[name]),
    runs: Object.keys(CODEX_COMMAND_RUNS).filter((name) => !declared.includes(name)),
  }
}

/** A declared chat command with its arguments, or null for a message. */
export function codexChatCommand(text: string): { run: CodexCommandRun; args: string } | null {
  const match = /^\s*\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text)
  const run = match && Object.hasOwn(CODEX_COMMAND_RUNS, match[1]!) ? CODEX_COMMAND_RUNS[match[1]!] : undefined
  return run ? { run, args: match![2] ?? '' } : null
}
