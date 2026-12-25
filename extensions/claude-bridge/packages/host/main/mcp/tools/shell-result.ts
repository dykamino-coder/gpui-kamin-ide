import type { textResult } from '../tool-result'

export type McpResult = ReturnType<typeof textResult> & { exitCode?: number | null; stderr?: string; cancelled?: boolean }
