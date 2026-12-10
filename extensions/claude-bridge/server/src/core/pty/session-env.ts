// ============================================================================
// PTY Session — environment + CLI args + system prompt builders.
// Pure factories pulled out of `session-core.ts` so they can be unit-tested
// and so the core file shrinks below the 1k-LOC ceiling.
// ============================================================================

import os from 'node:os'
import { engineNetworkEnvironment } from '../network/environment'
import { BASH_HOME_ENV } from '../hooks/hook-environment'
import { injectProxyEnv } from '../config/settings'
import { config, DEFAULT_SESSION_MODEL } from '../config'
import type { SessionConfig } from './types'
import { MCP_TOOL_NAMES } from './mcp-http-handler'
import { BRIDGE_ONLY_MCP_TOOLS } from './mcp-tools-defs'
import { buildSystemPrompt } from './system-prompt'

export { buildSystemPrompt }

// ---------------------------------------------------------------------------
// Built-in tools blocked at the CLI flag level. Three layers:
//   1. `MCP_TOOL_NAMES` — every tool the bridge re-implements via MCP.
//   2. `EXTRA_NATIVE_DENY` — CLI internal tools we DON'T support remotely
//      (background tasks, cron, monitor).
//   3. `LEGACY_DENY` — vestigial names kept for safety.
// Native survivors: Agent, TaskCreate/etc, Skill, ToolSearch, WebSearch,
// EnterPlanMode/ExitPlanMode, Sleep — all kept. (TeamCreate/TeamDelete were
// removed from the CLI in 2.1.178 — every session now has one implicit team —
// so they're no longer named here.)
//
// SendMessage was here on the assumption that inter-agent messaging needs
// remote/host support — it does NOT. It is a native CLI tool that runs fully
// in-process against file mailboxes under `~/.claude/teams/` (no MCP, no host
// round-trip, no Read/exec dependency), and `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`
// is already on (session-settings). Denying it just cut teammates off from the
// team-lead — they could only return via final text. Allowed now.
// ---------------------------------------------------------------------------
export const EXTRA_NATIVE_DENY = ['Monitor', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger']
// The old 'ListMcpResources'/'ReadMcpResource' entries were misspelled (the
// real natives are ListMcpResourcesTool/ReadMcpResourceTool) so they never
// denied anything. Dropped — the bridge now answers resources/list itself
// (empty), so the natives resolve cleanly instead of erroring.
// LEGACY_DENY выпилен: TodoRead не существует в CLI годами (аудит 2.1.220).
export const LEGACY_DENY: string[] = []
export { BRIDGE_ONLY_MCP_TOOLS }

/** Lazily-resolved (avoids import-time circular evaluation with
 *  mcp-http-handler.ts: that module triggers session-manager, which re-exports
 *  this file → spreading MCP_TOOL_NAMES at module load throws "not iterable"
 *  during the initialisation half-order). At runtime when buildClaudeArgs is
 *  invoked, the constant is fully populated. */
export function getDisallowedBuiltinTools(): string[] {
  return [...MCP_TOOL_NAMES.filter((name) => !BRIDGE_ONLY_MCP_TOOLS.has(name)), ...EXTRA_NATIVE_DENY, ...LEGACY_DENY]
}
/** @deprecated kept for tests — prefer `getDisallowedBuiltinTools()` to get a
 *  freshly-evaluated list that's safe under cyclic imports. */
export const DISALLOWED_BUILTIN_TOOLS = new Proxy([] as string[], {
  get(_t, prop) {
    const arr = getDisallowedBuiltinTools()
    return (arr as any)[prop]
  },
})

/** Общая среда интерактивных CLI: настройки сетевого прокси, без флагов движка. */
export function buildInteractiveEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>

  // Remove Claude Code session markers (avoid nesting)
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_SESSION

  // Inject proxy settings
  injectProxyEnv(env)
  return env
}

/** Флаги Claude остаются в его фабрике окружения. */
export function buildSessionEnv(sessionId: string, userName: string): Record<string, string> {
  const env = buildInteractiveEnv()
  engineNetworkEnvironment('claude', env)

  env[BASH_HOME_ENV] = os.homedir()

  // Skip ALL interactive dialogs (effort, trust, onboarding, grove, etc.)
  // IS_DEMO=1 bypasses the entire pcq() dialog gate function in CLI
  env.IS_DEMO = '1'

  // Effort travels ONLY as the `--effort` flag. CLAUDE_CODE_EFFORT_LEVEL pins
  // the level for the whole process: a live `/effort <level>` is then refused
  // ("CLAUDE_CODE_EFFORT_LEVEL=… overrides this session"), which forced a PTY
  // restart for every effort change. Verified on 2.1.296: without the env the
  // flag sets the starting level (and beats a per-model level saved in
  // settings), and `/effort` changes it in place. An inherited value from the
  // server's own environment is dropped for the same reason.
  delete env.CLAUDE_CODE_EFFORT_LEVEL

  // Suppress background API calls that waste quota:
  // - prompt_suggestion: forks context after every assistant turn
  // - session_memory: reads/writes .md after every turn
  // - background tasks: agent run_in_background
  // - file checkpointing: useless for bridge (files are on client)
  // NOTE: terminal title (topic detection via haiku) is ENABLED — it generates
  //       session summary that we use for resume labels and sidebar display.
  env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = 'false'
  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1'
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  env.CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING = '1'

  // Per-CLI cost trims for the headless multi-session pool (verified against the
  // real 2.1.202 binary — every flag's read-site + gated feature grep-confirmed):
  //
  // NONESSENTIAL_TRAFFIC → "essential-traffic" mode: kills the per-session
  //   version-check, MCP-registry/directory fetch, Grove settings, Claude
  //   Projects, DesignSync, asset fetch and error-reporting (Sentry). It sits on
  //   a SEPARATE branch from telemetry and does NOT touch OTEL export,
  //   streaming, resume, MCP tool routing, or the terminal title.
  //   2.1.312–2.1.318 needed the account feature flags for MCP Tasks, so the
  //   trim was dropped; since 2.1.319 terminal MCP Tasks work without fetching
  //   flags, so it is back.
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  // Bridge's long local tools rely on the CLI moving an MCP task to the
  // background at once and reporting its completion later (2.1.319+). Native
  // background Bash stays off above; an inherited opt-out must not turn
  // Bridge's tasks back into blocking calls.
  delete env.CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND
  delete env.CLAUDE_CODE_DISABLE_MCP_TASKS
  // Memory subsystem: we already run with auto-memory off, so kill its two
  // background costs too — the 60-min periodic resync timer and the startup
  // multi-store bulk inflate.
  env.CLAUDE_CODE_DISABLE_MEMORY_PERIODIC_RESYNC = '1'
  env.CLAUDE_CODE_DISABLE_MEMORY_BULK_INFLATE = '1'
  // The bridge owns marketplace installation/dependency resolution and does
  // not expose Cron, so disable those two native startup paths. Workflows stay
  // enabled: plugin workflow entrypoints are materialized in proxy plugins.
  env.CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL = '1'
  env.CLAUDE_CODE_DISABLE_CRON = '1'
  delete env.CLAUDE_CODE_DISABLE_WORKFLOWS
  // Pin the flicker-free fullscreen (alt-screen, virtualized-scrollback)
  // renderer. Without this the renderer is chosen by a gradual-rollout feature
  // flag, so sessions land on EITHER fullscreen or the classic main-screen
  // renderer non-deterministically. Live frame-timing A/B (2.1.202, animated
  // turn): classic emits ~2× the per-frame terminal patches of fullscreen
  // (44 vs 22 avg) — the patches are exactly what our output hot-path processes.
  // Pinning fullscreen makes the per-session CPU both lower AND reproducible.
  env.CLAUDE_CODE_NO_FLICKER = '1'

  // Disable the "This session is X old / Y tokens — Resume from summary?"
  // dialog that CLI shows on resume of long-running sessions. Defaults are
  // 70 minutes / 100k tokens; setting both to absurdly large numbers keeps
  // the gate from ever firing. Bridge already routes resume through
  // settingsDir + JSONL so the user always wants "continue full session"
  // here — the dialog just steals focus and breaks PTY auto-flow when
  // the chat panel is hidden. Same trick neutralises the older
  // IdleReturnDialog ("You've been away …").
  env.CLAUDE_CODE_RESUME_THRESHOLD_MINUTES = '99999999'
  env.CLAUDE_CODE_RESUME_TOKEN_THRESHOLD = '999999999'
  env.CLAUDE_CODE_IDLE_THRESHOLD_MINUTES = '99999999'
  env.CLAUDE_CODE_IDLE_TOKEN_THRESHOLD = '999999999'

  // MCP_TIMEOUT in Claude Code is actually the CONNECTION timeout for the
  // MCP server handshake, not the per-tool-call timeout (per CLI source
  // `services/mcp/client.ts:getConnectionTimeoutMs()`; default 30s). For
  // tool calls CLI uses MCP_TOOL_TIMEOUT with a default of ~27.8h, so we
  // don't need to set it. Keeping MCP_TIMEOUT at 60s gives the bridge
  // plenty of room to come up under load without hanging forever on a
  // broken setup.
  env.MCP_TIMEOUT = '60000'

  // BASH_DEFAULT_TIMEOUT_MS / BASH_MAX_TIMEOUT_MS apply to CLI's built-in
  // Bash tool, which we disable via --disallowedTools. They do NOT propagate
  // to MCP-routed tools (verified in CLI source `tools/BashTool/prompt.ts`).
  // Still set defensively in case a future CLI version starts honouring
  // them for MCP — costs nothing if they're a no-op.
  env.BASH_DEFAULT_TIMEOUT_MS = '1500000' // 25 min default
  env.BASH_MAX_TIMEOUT_MS = '1800000' // 30 min ceiling

  // Anthropic API request timeout. CLI 2.1.101 fixed a hardcoded 5min cap
  // that was ignoring this var — extended thinking and slow gateways
  // (Bedrock/Vertex with high-effort Opus 4.8) routinely exceed 5min.
  // 30 minutes lets long deliberations finish; the CLI's own stalled-stream
  // detection (5min no-data abort, also added in 2.1.105) handles genuine
  // hangs, so we don't risk masking real failures by raising this.
  env.API_TIMEOUT_MS = '1800000'

  // Raise MCP output token limit (default 25k) for tools returning big
  // results. Grep -C 20 on a 100-hit match easily produces 400+ KB of text
  // (~100k tokens). Below this, Claude Code spills the result to a tool-
  // results file and asks the model to read it back in chunks — functional
  // but clunky, and it eats more context than just returning the text
  // directly. 200k keeps us under MAX_GREP_BYTES (10 MB) which is our own
  // hard ceiling, while letting realistic grep results pass through cleanly.
  env.MAX_MCP_OUTPUT_TOKENS = '200000'

  // OpenTelemetry — send metrics to our OTLP receiver
  env.CLAUDE_CODE_ENABLE_TELEMETRY = '1'
  env.OTEL_METRICS_EXPORTER = 'otlp'
  env.OTEL_LOGS_EXPORTER = 'otlp'
  env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json'
  env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${config.port}/otel`
  // Export every 30s (was 10s/5s). At N concurrent sessions each CLI POSTs OTLP
  // metrics+logs to /otel on this cadence and the server parses + writes them to
  // DuckDB; 30s cuts that per-session CPU/net/DB load ~3-6× — dashboard stats
  // just refresh a bit less often (correctness unchanged).
  env.OTEL_METRIC_EXPORT_INTERVAL = '30000'
  env.OTEL_LOGS_EXPORT_INTERVAL = '30000'
  env.OTEL_LOG_TOOL_DETAILS = '1'
  env.OTEL_RESOURCE_ATTRIBUTES = `user.name=${userName},session.custom_id=${sessionId}`

  return env
}

/** Only the retired Opus 4/4.1 IDs get the legacy resume fallback. Newer
 *  Opus 4.x models remain available and must keep an existing session's choice. */
export function modelForResume(requestedModel: string): string {
  return /^claude-opus-4(?:$|-20250514$|-(?:0|1)(?:$|[-\[]))/.test(requestedModel)
    ? DEFAULT_SESSION_MODEL
    : requestedModel
}

/** `--thinking-display summarized` unless the session (or the server through
 *  CLAUDE_BRIDGE_THINKING_DISPLAY) chose the CLI's own `updates` display, or
 *  the session's extra flags already name a display. */
export function thinkingDisplayArgs(sessionConfig: SessionConfig): string[] {
  if (sessionConfig.extraArgs?.some((arg) => arg === '--thinking-display' || arg.startsWith('--thinking-display=')))
    return []
  const display =
    sessionConfig.thinkingDisplay ??
    (process.env.CLAUDE_BRIDGE_THINKING_DISPLAY === 'updates' ? 'updates' : 'summarized')
  return display === 'summarized' ? ['--thinking-display', 'summarized'] : []
}

/** Claude Code tells the model its exact id but not the `--effort` it runs
 *  with; this line does. A live `/effort` later in the chat changes the level
 *  without a respawn; the next user message then names the new level in a
 *  hidden block (effort-note.ts). */
export function claudeEffortLine(effort: string): string {
  return [
    '## Reasoning effort',
    `This chat was started with reasoning effort \`${effort}\`. A later \`/effort\` command, or a Bridge note in a user message that names a new reasoning effort, sets the current level.`,
    'When asked about your reasoning effort, answer with that exact level.',
  ].join('\n')
}

export function buildClaudeArgs(sessionConfig: SessionConfig, pluginDirs: readonly string[] = []): string[] {
  const args: string[] = [
    '--disallowedTools',
    getDisallowedBuiltinTools().join(','),
    ...(sessionConfig.claudePermissionMode
      ? ['--permission-mode', sessionConfig.claudePermissionMode]
      : ['--dangerously-skip-permissions']),
    // An approved plan returns to the mode before Plan (plan-approval.ts). The
    // CLI enters Bypass only when its launch allows it, and that flag also lets
    // the person pick Bypass in the Console (its plan dialog, Shift+Tab): it is
    // given only to a chat that already ran in Bypass before Plan.
    ...(sessionConfig.claudePermissionMode === 'plan' && sessionConfig.claudeBypassBeforePlan
      ? ['--allow-dangerously-skip-permissions']
      : []),
    '--effort',
    sessionConfig.effort || 'high',
  ]
  args.push(...thinkingDisplayArgs(sessionConfig))

  // --model overrides the transcript's model on --resume. createSession
  // normally recovers that model first; if a transcript has no readable model,
  // omit the flag and let Claude Code restore it itself.
  if (!sessionConfig.resumeConversationId || sessionConfig.model) {
    const requestedModel = sessionConfig.model || DEFAULT_SESSION_MODEL
    const effectiveModel = modelForResume(requestedModel)
    args.push('--model', effectiveModel)
  }

  // Resume a previous conversation
  if (sessionConfig.resumeConversationId) {
    args.push('--resume', sessionConfig.resumeConversationId)
  } else if (sessionConfig.pristineClaudeId && sessionConfig.claudePermissionMode) {
    args.push('--session-id', sessionConfig.pristineClaudeId)
  }

  // Inject system prompt with working directory info and MCP instructions
  const systemPrompt = buildSystemPrompt(
    sessionConfig.cwd,
    sessionConfig.basePrompt,
    sessionConfig.transcriptMirrorDir,
    sessionConfig.host,
  )
  args.push('--append-system-prompt', `${systemPrompt}\n\n${claudeEffortLine(sessionConfig.effort || 'high')}`)

  for (const pluginDir of pluginDirs) args.push('--plugin-dir', pluginDir)

  if (sessionConfig.extraArgs) {
    if (
      sessionConfig.claudePermissionMode &&
      sessionConfig.extraArgs.some((arg) =>
        /^--(permission-mode|dangerously-skip-permissions|allow-dangerously-skip-permissions)(=|$)/.test(arg),
      )
    )
      throw new Error('Conflicting launch flags for the explicitly selected Claude permission mode.')
    args.push(...sessionConfig.extraArgs)
  }

  return args
}
