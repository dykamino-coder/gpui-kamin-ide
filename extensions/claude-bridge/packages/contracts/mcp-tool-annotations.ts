// Annotations shared by the Bridge MCP tool definitions (mcp-tools*.ts).
/** MCP tool annotation (spec 2025-03-26): the tool does not modify its
 *  environment — no files, processes or repository state. An engine's plan
 *  mode lets only such tools run (antigravity-launch.ts PreToolUse). */
export const READ_ONLY = { readOnlyHint: true } as const
