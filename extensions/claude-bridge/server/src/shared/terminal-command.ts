/** Slash commands may be namespaced; a slash-prefixed path is ordinary text. */
export const TERMINAL_COMMAND = /^\s*\/[A-Za-z][\w:-]*(?:\s|$)/
