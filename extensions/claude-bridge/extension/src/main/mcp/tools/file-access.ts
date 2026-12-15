import { withPathAccess } from '../../../../../server/src/shared/file-access'
import { errorResult, type McpResult } from '../tool-result'

export function withFileAccess(
  file: string,
  mode: 'read' | 'write',
  signal: AbortSignal | undefined,
  task: () => Promise<McpResult>,
): Promise<McpResult> {
  return withPathAccess(file, mode, task, signal && {
    signal, result: () => errorResult('File operation cancelled'),
  })
}
