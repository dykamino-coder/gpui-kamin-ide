/** How the standing rules name the engine's CLI and its server-side settings
 *  directory; each engine's value lives in its registry entry (engine/engines.ts). */
export interface EngineRuntimeText {
  readonly cli: string
  readonly settingsHome: string
}

export const CLAUDE_RUNTIME_TEXT: EngineRuntimeText = { cli: 'Claude Code', settingsHome: '~/.claude' }

// Модель может меняться после установки промпта; не фиксируем её имя в тексте.
// `place` — объявленное хостом место исполнения; без него текст прежний.
export function runtimeSettingsContext(place?: string, runtime: EngineRuntimeText = CLAUDE_RUNTIME_TEXT): string {
  const where = place
    ? `not ${place}. The \`${runtime.settingsHome}\` on ${place} is a different place and edits there reach this session only through Bridge synchronization.`
    : `not the user's machine. The user's local \`${runtime.settingsHome}\` is a different place and local edits reach this session only through Bridge synchronization.`
  return `## ${runtime.cli} runtime
\`/model\`, \`/status\` and the settings paths the CLI mentions belong to the server container, ${where} Take the active model from \`/status\` or response metadata; if neither is available, say it is unverified.`
}

export const RUNTIME_SETTINGS_CONTEXT = runtimeSettingsContext()
