// Chat commands that codex's own TUI runs through app-server requests, run the
// same way in a Bridge ChatGPT chat (codex-rs app-server-protocol common.rs):
// /review → review/start (a review turn on the chat's own thread), /mcp →
// mcpServerStatus/list, /skills → skills/list, /cost → account/usage/read.
// A returned text is the command's answer in the chat; none of them sends the
// typed text to the model.

export interface AppServerRequester {
  request<T = unknown>(method: string, params?: unknown): Promise<T>
}
export interface CommandTarget {
  rpc: AppServerRequester
  threadId: string | null
  cwd: string
}

const NO_THREAD = 'This chat has no ChatGPT conversation yet: send a message first.'

/** `/review` reviews the working tree's uncommitted changes; `/review <text>`
 *  reviews by those instructions (ReviewTarget uncommittedChanges / custom). */
export async function reviewCommand(target: CommandTarget, args: string): Promise<string | void> {
  if (!target.threadId) return NO_THREAD
  const instructions = args.trim()
  await target.rpc.request('review/start', {
    threadId: target.threadId,
    target: instructions ? { type: 'custom', instructions } : { type: 'uncommittedChanges' },
    delivery: 'inline',
  })
}

interface McpServerStatus {
  name: string
  runtimeStatus?: string | null
  authStatus?: string
  tools?: Record<string, unknown>
  toolsError?: string | null
}

/** The chat's MCP servers with their connection and tools, as codex sees them. */
export async function mcpCommand(target: CommandTarget): Promise<string> {
  const servers: McpServerStatus[] = []
  let cursor: string | null = null
  // Pages until the server says there are no more (bounded against a loop).
  for (let page = 0; page < 20; page++) {
    const response: { data?: McpServerStatus[]; nextCursor?: string | null } = await target.rpc.request(
      'mcpServerStatus/list',
      {
        detail: 'toolsAndAuthOnly',
        ...(target.threadId ? { threadId: target.threadId } : {}),
        ...(cursor ? { cursor } : {}),
      },
    )
    servers.push(...(response.data ?? []))
    cursor = response.nextCursor ?? null
    if (!cursor) break
  }
  if (!servers.length) return 'No MCP servers are configured for this chat.'
  return [
    'MCP servers of this chat:',
    ...servers.map((server) => {
      const tools = Object.keys(server.tools ?? {}).length
      const state = server.runtimeStatus ?? (server.authStatus === 'notLoggedIn' ? 'not signed in' : 'status unknown')
      const detail = server.toolsError ? `tools unavailable: ${server.toolsError}` : `${tools} tools`
      return `• ${server.name} — ${state}, ${detail}`
    }),
  ].join('\n')
}

interface SkillsEntry {
  skills?: { name: string; description?: string; shortDescription?: string; enabled?: boolean }[]
  errors?: { path?: string; message?: string }[]
}

/** The skills codex loads for the chat's folder, and the ones it could not. */
export async function skillsCommand(target: CommandTarget): Promise<string> {
  const response: { data?: SkillsEntry[] } = await target.rpc.request('skills/list', { cwds: [target.cwd] })
  const skills = (response.data ?? []).flatMap((entry) => entry.skills ?? [])
  const errors = (response.data ?? []).flatMap((entry) => entry.errors ?? [])
  const lines = skills.length
    ? [
        'Skills of this chat:',
        ...skills.map((skill) =>
          `• ${skill.name}${skill.enabled === false ? ' (disabled)' : ''} — ${skill.shortDescription || skill.description || ''}`.trimEnd(),
        ),
      ]
    : ['No skills are available in this chat.']
  if (errors.length)
    lines.push('Skills that failed to load:', ...errors.map((error) => `• ${error.path ?? ''}: ${error.message ?? ''}`))
  return lines.join('\n')
}

interface ThreadUsage {
  estimatedUsageCreditsMicros?: number
  estimatedUsageUsdMicros?: number | null
  nativeUsageUsdMicros?: number | null
  groups?: {
    model?: string | null
    reasoningEffort?: string | null
    inputTokens?: number | null
    cachedInputTokens?: number | null
    outputTokens?: number | null
  }[]
}

const count = (value: number | null | undefined) => (typeof value === 'number' ? value.toLocaleString('en-US') : '?')
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`

/** What this conversation cost, as codex estimates it (account/usage/read). */
export async function costCommand(target: CommandTarget): Promise<string> {
  if (!target.threadId) return NO_THREAD
  const response: { threadUsage?: ThreadUsage | null } = await target.rpc.request('account/usage/read', {
    threadId: target.threadId,
  })
  const usage = response.threadUsage
  if (!usage) return 'ChatGPT gives no usage estimate for this conversation.'
  const usd = usage.nativeUsageUsdMicros ?? usage.estimatedUsageUsdMicros
  const credits = (usage.estimatedUsageCreditsMicros ?? 0) / 1_000_000
  const total =
    typeof usd === 'number' ? `${dollars(usd)} (${credits.toFixed(2)} credits)` : `${credits.toFixed(2)} credits`
  return [
    `Estimated cost of this conversation: ${total}`,
    ...(usage.groups ?? []).map(
      (group) =>
        `• ${group.model ?? 'model'}${group.reasoningEffort ? ` ${group.reasoningEffort}` : ''}: ` +
        `${count(group.inputTokens)} input (${count(group.cachedInputTokens)} cached), ${count(group.outputTokens)} output tokens`,
    ),
  ].join('\n')
}
