// How long a model's call of a Bridge gateway tool may run, the same for every
// engine: Claude Code's default MCP_TOOL_TIMEOUT (~27.8 h), pinned so a CLI
// update cannot shorten it. A tool waiting on the user or a long build must not
// be cut off by the CLI; the client's own deadlines bound the call instead
// (extension request-deadline.ts).
export const MCP_TOOL_TIMEOUT_MS = 100_000_000
