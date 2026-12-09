/** Commands handled by the Codex chat driver (session-codex.ts), rather than
 * sent to the model as prompts. */
export const CODEX_CHAT_COMMANDS: readonly { name: string; description: string }[] = [
  { name: '/compact', description: 'Compact conversation context' },
  { name: '/rename', description: 'Rename the conversation' },
]
