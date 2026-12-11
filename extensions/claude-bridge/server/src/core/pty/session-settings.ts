// ============================================================================
// PTY Session — settings dir / CLAUDE.md / sync data plumbing.
// All filesystem-touching helpers extracted from `session-core.ts` so the
// core file stays under the size ceiling and these helpers can be tested
// or replaced (e.g. mocked) independently.
// ============================================================================

import fs from 'fs'
import path from 'path'
import os from 'os'
import { config } from '../config'
import { debugLog, warnLog } from '../logging'
import { getUserSyncDir, getProjectSyncDir } from '../sync/storage'
import { mergeAllHooks } from '../hooks/source-merger'
import { rewriteHooksForCli } from '../hooks/proxy-rewriter'
import { bridgeStatusHookMatchers } from '../hooks/bridge-status-hooks'
import type { HookMatcher } from '../hooks/types'
import { bridgeClaudeMd } from './bridge-default-claude-md'
import type { HostDeclaration } from './host-declaration'
import { getDisallowedBuiltinTools } from './session-env'
import { userConfigSnapshot } from './user-config-snapshot'
import { replaceSkillsOverlay, type ConfigurationRejection } from './skills-snapshot'
import { preModelSwitchAllowMatcher } from './live-switch'
import { writeStatusLineScript } from './session-statusline'
import { declareUserStatusLine, readUserStatusLine, USER_STATUSLINE_EVENT } from './user-statusline'
import { autoCompactEnv } from './auto-compact'
import { MCP_TOOL_TIMEOUT_MS } from './mcp-call-timeout'
import {
  hasCliHandlerConditions,
  readHookConditionState,
  HOOK_CONDITION_SESSION,
  HOOK_CONDITION_STATE,
} from '../hooks/cli-handler-conditions'

export { BRIDGE_DEFAULT_CLAUDE_MD } from './bridge-default-claude-md'

export const SESSIONS_BASE = path.join(os.homedir(), '.claude', 'bridge-sessions')

/** The session's .mcp.json server that carries the Bridge tools. */
export const USER_TOOLS_SERVER = 'user-tools'

/**
 * Convert a user path like "C:\Users\alice\Projects\my-app" into a safe dir name suffix.
 * Result: "C_Users_alice_Projects_my-app" (truncated to 80 chars max).
 */
export function sanitizeDirName(userPath: string): string {
  return userPath
    .replace(/^[A-Za-z]:/, (m) => m.charAt(0)) // C: → C
    .replace(/[\\/:*?"<>|]+/g, '_') // unsafe chars → underscore
    .replace(/_+/g, '_') // collapse multiple underscores
    .replace(/^_|_$/g, '') // trim leading/trailing underscores
    .slice(0, 80)
}

/**
 * Ensure trust flags are set in ~/.claude.json for the settingsDir.
 * Without this, Claude CLI shows "Do you trust the files in this folder?" on first run.
 */
export function ensureTrustFlags(settingsDir: string): void {
  const claudeJsonPath = path.join(os.homedir(), '.claude.json')

  let claudeJson: Record<string, unknown> = {}
  try {
    claudeJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'))
  } catch {
    // File doesn't exist or invalid JSON — start fresh
  }

  let changed = false

  // Global onboarding flags
  if (!claudeJson.hasCompletedOnboarding) {
    claudeJson.hasCompletedOnboarding = true
    changed = true
  }
  if (!claudeJson.hasTrustDialogAccepted) {
    claudeJson.hasTrustDialogAccepted = true
    changed = true
  }
  if (!claudeJson.hasCompletedProjectOnboarding) {
    claudeJson.hasCompletedProjectOnboarding = true
    changed = true
  }

  // Suppress effort level selection dialog
  if (!claudeJson.effortCalloutDismissed) {
    claudeJson.effortCalloutDismissed = true
    changed = true
  }
  if (!claudeJson.effortCalloutV2Dismissed) {
    claudeJson.effortCalloutV2Dismissed = true
    changed = true
  }
  if (!claudeJson.numStartups || (claudeJson.numStartups as number) <= 1) {
    claudeJson.numStartups = 5
    changed = true
  }

  // Per-project trust for the settingsDir
  if (!claudeJson.projects || typeof claudeJson.projects !== 'object') {
    claudeJson.projects = {}
  }
  const projects = claudeJson.projects as Record<string, Record<string, unknown>>
  const normalizedDir = path.resolve(settingsDir)

  if (!projects[normalizedDir]) {
    projects[normalizedDir] = {}
  }
  if (!projects[normalizedDir]!.hasTrustDialogAccepted) {
    projects[normalizedDir]!.hasTrustDialogAccepted = true
    projects[normalizedDir]!.hasCompletedProjectOnboarding = true
    changed = true
  }
  // Pre-approve project MCP servers
  if (!projects[normalizedDir]!.mcpServerApprovals) {
    projects[normalizedDir]!.mcpServerApprovals = {}
  }
  const approvals = projects[normalizedDir]!.mcpServerApprovals as Record<string, string>
  if (approvals[USER_TOOLS_SERVER] !== 'approved') {
    approvals[USER_TOOLS_SERVER] = 'approved'
    changed = true
  }

  // Also trust the base sessions directory
  const normalizedBase = path.resolve(SESSIONS_BASE)
  if (!projects[normalizedBase]) {
    projects[normalizedBase] = {}
  }
  if (!projects[normalizedBase]!.hasTrustDialogAccepted) {
    projects[normalizedBase]!.hasTrustDialogAccepted = true
    projects[normalizedBase]!.hasCompletedProjectOnboarding = true
    changed = true
  }

  if (changed) {
    fs.writeFileSync(claudeJsonPath, JSON.stringify(claudeJson, null, 2))
    debugLog('Trust flags set', { settingsDir: normalizedDir })
  }
}

/** Общие файлы беседы обновляются на диске, hooks возвращаются отдельным
 * снимком для --settings того же процесса, которому передаётся mcpToken. */
export function writeSessionSettings(
  sessionId: string,
  settingsDir: string,
  mcpToken: string,
  userCwd?: string,
  bearerHash?: string,
  mcpEndpoint?: { id: string; token: string },
): string {
  const port = config.port
  const mcpUrl = `http://127.0.0.1:${port}/mcp/${mcpEndpoint?.id ?? sessionId}`

  // ─── 1. MCP server config → .mcp.json (project root) ───
  const mcpConfig = {
    mcpServers: {
      [USER_TOOLS_SERVER]: {
        type: 'http',
        url: mcpUrl,
        headers: { Authorization: `Bearer ${mcpEndpoint?.token ?? mcpToken}` },
        // The CLI aborts a call that sends "no response or progress" for its
        // idle limit (300 s for an http server in 2.1.336) and takes the larger
        // of that limit and this per-server timeout. A question or a plan waits
        // for the person, silently, for as long as they take; Bridge bounds its
        // own calls (mcp-call-timeout.ts), so the server gets the same ceiling
        // as MCP_TOOL_TIMEOUT below.
        timeout: MCP_TOOL_TIMEOUT_MS,
      },
    },
  }
  fs.writeFileSync(path.join(settingsDir, '.mcp.json'), JSON.stringify(mcpConfig, null, 2))

  // ─── 2. Project settings → .claude/settings.json ───
  const claudeDir = path.join(settingsDir, '.claude')
  fs.mkdirSync(claudeDir, { recursive: true })

  // Merge hooks (user-global / synced / project / plugins) and rewrite each
  // command-type hook into an http proxy pointing at /api/hooks/<sid>/...
  // The synced copies are the ones that actually exist in the container —
  // the client uploads its ~/.claude/settings.json (and the project's) to
  // the per-token sync dir; container-local paths are empty by design.
  const syncedSettingsFiles: string[] = []
  if (bearerHash) {
    syncedSettingsFiles.push(path.join(getUserSyncDir(bearerHash), 'settings.json'))
    if (userCwd) {
      syncedSettingsFiles.push(path.join(getProjectSyncDir(bearerHash, userCwd), 'settings.json'))
    }
  }
  const merged = mergeAllHooks(
    userCwd,
    syncedSettingsFiles,
    bearerHash ? path.join(getUserSyncDir(bearerHash), 'plugins.json') : undefined,
  )
  // Inject bridge-owned status hooks (deterministic session state — see
  // hooks/bridge-status-hooks.ts). Appended AFTER the user/project/plugin merge
  // so both coexist: the CLI runs every matcher for an event, and these no-op
  // hooks' webhook firing is what drives session:activity.
  for (const { event, matcher, source } of bridgeStatusHookMatchers()) {
    const bucket = (merged.hooks as Record<string, HookMatcher[]>)[event] ?? []
    bucket.push(matcher)
    ;(merged.hooks as Record<string, HookMatcher[]>)[event] = bucket
    merged.sourceByMatcher.set(matcher, source)
  }
  // The relay credential is NOT interpolated here: it reaches the hook child
  // through the CLI's environment (HOOK_RELAY_TOKEN_ENV), so settings.json and
  // every surface that echoes the declaration stay free of the Bearer value.
  const rewrittenHooks = rewriteHooksForCli(
    sessionId,
    merged.hooks,
    (m) => merged.sourceByMatcher.get(m) ?? { kind: 'user' },
  )

  const settings: Record<string, unknown> = {
    permissions: { deny: settingsDenyRules() },
  }
  // Bridge-owned PreModelSwitch `allow`: a model picked in the chat UI is
  // applied live without the CLI's cache-warning dialog in the Console panel
  // (see live-switch.ts). Appended after user/plugin hooks, which still win
  // with `ask`/`deny`. Not relayed: it runs in the container and needs no
  // client round-trip, so it is added after the rewrite.
  const cliHooks: Record<string, unknown[]> = { ...(rewrittenHooks as Record<string, unknown[]>) }
  cliHooks.PreModelSwitch = [...(cliHooks.PreModelSwitch ?? []), preModelSwitchAllowMatcher()]
  // Каталог беседы переиспользуется при resume. CLI получает hooks через
  // --settings: чужой запуск и перезагрузка project settings не должны
  // подменять URL при неизменном Bearer в окружении живого процесса.
  // Перезапись settings.json также удаляет hooks от предыдущих версий Bridge.
  // Live subscription limits / context fill for the chat (session-statusline.ts).
  // The user's own status line is shown through the same script (user-statusline.ts).
  const userLine = readUserStatusLine(syncedSettingsFiles)
  declareUserStatusLine(sessionId, userLine)
  settings.statusLine = writeStatusLineScript(
    claudeDir,
    userLine ? `http://127.0.0.1:${port}/api/hooks/${sessionId}/${USER_STATUSLINE_EVENT}/user` : undefined,
    userLine?.padding,
  )
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify(settings, null, 2))

  // ─── 3. Local settings → .claude/settings.local.json ───
  // Launch models belong exclusively to buildClaudeArgs (--model / native
  // transcript restore). A second pin here outlives a live /model switch and
  // makes the CLI falsely warn that the old model will return on restart.
  // Rewriting this generated file also removes pins from older Bridge builds.
  // fallbackModel НЕ задаётся сознательно: без настроенной цепочки CLI при
  // недоступности модели честно роняет запрос вместо ТИХОГО перехода на более
  // слабую модель (решение пользователя: качество ответа важнее живучести;
  // раньше цепочка opus→sonnet→haiku подменяла модель незаметно).
  const localSettings = {
    skipDangerousModePermissionPrompt: true,
    env: {
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
      // One-hour prompt cache for the main loop and for subagents/teammates.
      // The CLI already uses 1h for the main loop on subscriptions, but caches
      // subagent requests for 5m only: every pause longer than that (a build,
      // CI, a long tool) rewrote the whole subagent context at the write price.
      // Read by name in 2.1.308+ (`promptCacheTtl` / `subagentPromptCacheTtl`).
      CLAUDE_CODE_PROMPT_CACHE_TTL: '1h',
      CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '1h',
      // Idle compaction (2.1.290+) summarizes a conversation left idle ~54 min
      // before its 1h cache expires. The default floor of 200k loses detail in
      // mid-size chats; only large ones are worth summarizing ahead of time.
      CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '350000',
      // Default CLI value is ~27.8h; pin explicitly so future CLI updates don't shrink it.
      MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS),
      // The image pins the CLI (the queued-delivery mod needs 2.1.322), and the
      // non-root `bridge` user cannot write the npm prefix, so the auto-updater
      // could only fail with "no write permission to npm prefix".
      DISABLE_AUTOUPDATER: '1',
    },
  }
  const localSettingsFile = path.join(claudeDir, 'settings.local.json')
  const hookConditionState = readHookConditionState(localSettingsFile)
  if (hookConditionState) Object.assign(localSettings.env, { [HOOK_CONDITION_STATE]: hookConditionState })
  fs.writeFileSync(localSettingsFile, JSON.stringify(localSettings, null, 2))

  ensureTrustFlags(settingsDir)

  debugLog('Session settings written', {
    sessionId,
    mcpUrl,
    settings: path.join(claudeDir, 'settings.json'),
  })
  // Auto-compaction policy (auto-compact.ts) goes with the --settings flag:
  // flag settings outrank user, project and local settings, and settings env
  // outranks the process env, so a stale value in a profile cannot win.
  return JSON.stringify({
    hooks: cliHooks,
    // The CLI asks before it connects a project .mcp.json server and keeps the
    // answer in .claude/settings.local.json, which every launch above rewrites.
    // Only the bypass launch had the startup responder confirm that dialog, so
    // a chat relaunched in another permission mode lost every Bridge tool.
    // Flag settings are honored in any folder and in every mode.
    enabledMcpjsonServers: [USER_TOOLS_SERVER],
    env: {
      ...autoCompactEnv(),
      ...(hasCliHandlerConditions(sessionId) ? { [HOOK_CONDITION_SESSION]: sessionId } : {}),
    },
  })
}

/**
 * Built-in tools denied through settings.json. Same list as the CLI's
 * `--disallowedTools` except `Read`: Claude CLI 2.1.296 applies a settings
 * `Read` deny rule to instruction-file loading, so the session cwd's
 * CLAUDE.md (synced project instructions, AGENTS.md fallback) was silently
 * never loaded. A `--disallowedTools Read` CLI rule still removes the native
 * Read tool but does not block instruction files (verified in Podman with
 * CLI 2.1.296), so the native tool stays disabled.
 */
export function settingsDenyRules(): string[] {
  return getDisallowedBuiltinTools().filter((tool) => tool !== 'Read')
}

export function writeSessionClaudeMd(settingsDir: string, host?: HostDeclaration): void {
  fs.writeFileSync(path.join(settingsDir, 'CLAUDE.md'), bridgeClaudeMd(host))
  debugLog('Session CLAUDE.md written')
}

// Глобальный файл не дублирует правила сессии и не содержит данных пользователя.
export const GLOBAL_BRIDGE_CLAUDE_MD =
  'Bridge standing instructions are in the CLAUDE.md at the current session working directory.\n'

export function ensureGlobalBridgeClaudeMd(): void {
  try {
    const globalClaudeMd = path.join(os.homedir(), '.claude', 'CLAUDE.md')
    fs.mkdirSync(path.dirname(globalClaudeMd), { recursive: true })
    const existing = fs.existsSync(globalClaudeMd) ? fs.readFileSync(globalClaudeMd, 'utf-8') : ''
    if (existing !== GLOBAL_BRIDGE_CLAUDE_MD) {
      fs.writeFileSync(globalClaudeMd, GLOBAL_BRIDGE_CLAUDE_MD, 'utf-8')
      debugLog('Global ~/.claude/CLAUDE.md set to session pointer')
    }
  } catch (e) {
    debugLog('Failed to write global bridge CLAUDE.md', { error: String(e) })
  }
}

/**
 * Remove `# User Instructions (synced)` and/or `# Project Instructions (synced)`
 * blocks from a CLAUDE.md so we can re-append fresh copies idempotently.
 *
 * Each block runs from its `# … (synced)` heading until either the next
 * heading of the same form or the end of the file.
 */
export function stripSyncedBlocks(
  content: string,
  opts: { stripUser?: boolean; stripProject?: boolean } = { stripUser: true, stripProject: true },
): string {
  const headings: string[] = []
  if (opts.stripUser !== false) headings.push('# User Instructions (synced)')
  if (opts.stripProject !== false) headings.push('# Project Instructions (synced)')
  if (headings.length === 0) return content

  const lines = content.split('\n')
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    const trimmed = line.trim()
    const isOurHeading = headings.includes(trimmed)
    const isOtherHeading = !isOurHeading && /^# [^\s]/.test(trimmed) && !trimmed.endsWith('(synced)')
    if (isOurHeading) {
      skipping = true
      continue
    }
    if (skipping && isOtherHeading) {
      skipping = false
      out.push(line)
      continue
    }
    if (skipping) continue
    out.push(line)
  }
  return out.join('\n')
}

/** Recursively copy directory contents (creates target if needed). */
export function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) copyDirRecursive(srcPath, destPath)
    else fs.copyFileSync(srcPath, destPath)
  }
}

/** Rebuild the exact effective skills tree for one live or new session.
 * User skills form the base and project skills override matching paths. */
export function refreshSessionSkills(
  settingsDir: string,
  tokenId: string,
  userCwd: string | undefined,
  reject?: ConfigurationRejection,
): void {
  const destination = path.join(settingsDir, '.claude', 'skills')
  userConfigSnapshot(tokenId, userCwd).overlay(destination, 'skills', reject)
  debugLog('[sync] Rebuilt effective session skills', {
    tokenId,
    project: userCwd,
    target: destination,
  })
}

/** Claude CLI instruction precedence for one directory: the primary file
 *  when it exists (even empty, it still counts as "has CLAUDE.md"),
 *  otherwise the AGENTS.md fallback. */
export function pickInstructionFile(
  dir: string,
  primary: string,
  fallback: string,
): { name: string; content: string } | null {
  for (const name of [primary, fallback]) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) return { name, content: fs.readFileSync(file, 'utf-8') }
  }
  return null
}

/**
 * Apply per-token synced data (user-level and project-level) to a session's CWD.
 * - User/project skills → exact session-local overlay
 * - User agents/commands → copied into the session-local .claude/
 * - User CLAUDE.md (or AGENTS.md without one) → appended to session CLAUDE.md (idempotent strip+append)
 * - Project CLAUDE.md pair, or the AGENTS.md pair when the project has no CLAUDE.md → CLAUDE.md slots
 * - Project files → copied into settingsDir (except .mcp.json and settings.json)
 */
export function applySyncData(
  settingsDir: string,
  tokenId: string,
  userCwd: string | undefined,
  reject?: ConfigurationRejection,
): void {
  try {
    const hash = tokenId
    const userDir = getUserSyncDir(hash)
    const claudeDir = path.join(settingsDir, '.claude')

    // Initial spawn and live reload must use identical overlay semantics. A
    // local copy also prevents project files from mutating the user snapshot.
    refreshSessionSkills(settingsDir, hash, userCwd, reject)
    const snapshot = userConfigSnapshot(hash, userCwd)
    for (const component of ['rules', 'agents', 'commands'])
      snapshot.overlay(path.join(claudeDir, component), component, reject)

    // ─── User-level sync ───
    if (fs.existsSync(userDir)) {
      // Proxy-plugin roots keep native plugin namespaces and are immutable for
      // the lifetime of this CLI spawn. Plugin configuration changes require a
      // session restart (same contract as Claude Code's plugin configuration).
      const syncedPlugins = path.join(userDir, 'plugins')
      const sessionPlugins = path.join(settingsDir, '.bridge-plugins')
      replaceSkillsOverlay(sessionPlugins, syncedPlugins, undefined, reject)

      // Append user instructions (idempotent strip + append): CLAUDE.md, or
      // AGENTS.md when the user has no CLAUDE.md (same rule as the project).
      const userInstructions = pickInstructionFile(userDir, 'CLAUDE.md', 'AGENTS.md')
      if (userInstructions) {
        const sessionClaudeMd = path.join(settingsDir, 'CLAUDE.md')
        const userContent = userInstructions.content
        if (userContent.trim()) {
          const existingRaw = fs.existsSync(sessionClaudeMd) ? fs.readFileSync(sessionClaudeMd, 'utf-8') : ''
          const cleaned = stripSyncedBlocks(existingRaw)
          fs.writeFileSync(
            sessionClaudeMd,
            cleaned.trimEnd() + '\n\n# User Instructions (synced)\n\n' + userContent,
            'utf-8',
          )
          debugLog('[sync] Appended user instructions', { tokenId: hash, source: userInstructions.name })
        }
      }

      // NEVER mirror to global ~/.claude/CLAUDE.md — the bridge container
      // shares HOME across all tokens and a "last-token-wins" mirror leaks
      // one user's instructions (corp proxy whitelists, custom MCP routing,
      // company-internal rules) into every other concurrent session.
      // Session CLAUDE.md sits at <settingsDir>/CLAUDE.md and already has
      // the synced user content appended above — CLI picks it up via cwd.
      // Older bridge builds wrote per-token content into the global file;
      // re-pin it back to the tenant-agnostic default on every spawn.
      ensureGlobalBridgeClaudeMd()
    }

    // ─── Project-level sync ───
    if (userCwd) {
      const projDir = getProjectSyncDir(hash, userCwd)
      if (fs.existsSync(projDir)) {
        // Project instructions follow Claude CLI's AGENTS.md rule (2.1.277,
        // default `claude-md-or-agents-md`): a project with no CLAUDE.md of
        // its own uses AGENTS.md exactly where CLAUDE.md would be. The CLI
        // cannot apply that rule itself here: its cwd is settingsDir, whose
        // Bridge-written CLAUDE.md always exists. So Bridge resolves it.
        const hasProjectClaudeMd =
          fs.existsSync(path.join(projDir, 'CLAUDE.md')) || fs.existsSync(path.join(projDir, '.claude', 'CLAUDE.md'))
        const rootName = hasProjectClaudeMd ? 'CLAUDE.md' : 'AGENTS.md'
        const dotRel = path.join('.claude', rootName)

        // Raw AGENTS.md beside a project CLAUDE.md is kept too: under the
        // CLI default it is ignored (CLAUDE.md wins), with instructionFiles
        // `claude-md-and-agents-md` the CLI loads it. In the fallback case the
        // content already sits in the CLAUDE.md slots, so no raw copy (no
        // double load).
        for (const rel of ['AGENTS.md', path.join('.claude', 'AGENTS.md')]) {
          const dst = path.join(settingsDir, rel)
          fs.rmSync(dst, { force: true })
          const src = path.join(projDir, rel)
          if (hasProjectClaudeMd && fs.existsSync(src)) {
            fs.mkdirSync(path.dirname(dst), { recursive: true })
            fs.copyFileSync(src, dst)
            debugLog('[sync] Mirrored project AGENTS.md beside CLAUDE.md', { tokenId: hash, file: rel })
          }
        }

        // Append project instructions to session CLAUDE.md (idempotent —
        // strips any prior `# Project Instructions (synced)` block first).
        const projRootFile = path.join(projDir, rootName)
        if (fs.existsSync(projRootFile)) {
          const sessionClaudeMd = path.join(settingsDir, 'CLAUDE.md')
          const projContent = fs.readFileSync(projRootFile, 'utf-8')
          if (projContent.trim()) {
            const existingRaw = fs.existsSync(sessionClaudeMd) ? fs.readFileSync(sessionClaudeMd, 'utf-8') : ''
            const cleaned = stripSyncedBlocks(existingRaw, { stripUser: false, stripProject: true })
            fs.writeFileSync(
              sessionClaudeMd,
              cleaned.trimEnd() + '\n\n# Project Instructions (synced)\n\n' + projContent,
              'utf-8',
            )
            debugLog('[sync] Appended project instructions', { tokenId: hash, project: userCwd, source: rootName })
          }
        }

        // Copy .claude/CLAUDE.md (or, without any project CLAUDE.md,
        // .claude/AGENTS.md) into the session's .claude/CLAUDE.md slot.
        const projDotFile = path.join(projDir, dotRel)
        if (fs.existsSync(projDotFile)) {
          const target = path.join(claudeDir, 'CLAUDE.md')
          const content = fs.readFileSync(projDotFile, 'utf-8')
          if (content.trim()) {
            fs.mkdirSync(claudeDir, { recursive: true })
            fs.writeFileSync(target, content, 'utf-8')
            debugLog('[sync] Copied project .claude instructions', { tokenId: hash, project: userCwd, source: dotRel })
          }
        }

        // Copy .claude.json (NOT .mcp.json or .claude/settings.json — bridge generates those)
        const projClaudeJson = path.join(projDir, '.claude.json')
        if (fs.existsSync(projClaudeJson)) {
          const target = path.join(settingsDir, '.claude.json')
          fs.copyFileSync(projClaudeJson, target)
          debugLog('[sync] Copied project .claude.json', { tokenId: hash, project: userCwd })
        }

        debugLog('[sync] Project sync applied', { tokenId: hash, project: userCwd })
      }
    }
  } catch (err) {
    // Sync failure should never block session creation
    warnLog('[sync] Failed to apply sync data (non-fatal)', { error: String(err), tokenId })
  }
}
