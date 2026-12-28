// How Bridge starts the Antigravity CLI and knows its prompt, for its chats,
// its card and the administrator's console alike.

// Names found in the official 1.5.20 binary, meaning inferred from the name
// until the owner's live run: the container has no keyring/D-Bus, so sign-in
// is kept in files on the Antigravity volume; the operator, not the CLI,
// decides when its version changes.
// Checked against the code of agy 1.5.20: exactly "1" turns file storage on,
// exactly "true" turns the automatic update off (agy ignores "1" there).
export const AGY_LAUNCH_ENV = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } as const

/** The agy binary every Bridge process of this engine runs (chats, `agy models`,
 *  `-p` answers, the card's version probe and the console). The image sets it to
 *  the pinned install (Dockerfile): agy's own updater installs a newer agy into
 *  `~/.antigravity/bin`, and which one `agy` finds then depends on PATH order
 *  (the container's PATH has `~/.antigravity/bin` first, the server's npm start
 *  puts /usr/local/bin first). Unset: `agy` from PATH. */
export const AGY_CLI_ENV = 'BRIDGE_AGY_CLI'
export function agyCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env[AGY_CLI_ENV]?.trim() || 'agy'
}

/** The CLI in the shared home, as the console of the dashboard runs it. */
export const AGY_TERMINAL = `mkdir -p "$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli" && HOME="$BRIDGE_ANTIGRAVITY_HOME" ANTIGRAVITY_APP_DATA_DIR="$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli" ${Object.entries(
  AGY_LAUNCH_ENV,
)
  .map(([key, value]) => `${key}=${value}`)
  .join(' ')} "\${${AGY_CLI_ENV}:-agy}"`

// Footer of the agy 1.5.20 TUI once its input prompt accepts typing.
export const AGY_PROMPT_READY = 'for shortcuts'

// agy 1.5.20 in the Bridge image showed its prompt 0.8–1.6 s after the console
// opened (first launch of the server included); the wait allows ten times that.
export const AGY_STARTUP_TIMEOUT_MS = 15_000

/** Text typed once the console shows its prompt. */
export const agyTypes = (text: string) => ({ ready: AGY_PROMPT_READY, text, timeoutMs: AGY_STARTUP_TIMEOUT_MS })
