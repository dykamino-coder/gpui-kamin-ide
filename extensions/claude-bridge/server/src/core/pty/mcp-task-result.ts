/** Preserve structured tool responses, bounding the bytes retained for one task. */
import { isRecord } from '@kamin/bridge-contracts/is-record'
export function taskResult(result: unknown, limit: number): Record<string, unknown> {
  let normalized =
    isRecord(result) && Array.isArray((result as Record<string, unknown>).content)
      ? (result as Record<string, unknown>)
      : {
          content: [
            {
              type: 'text',
              text: typeof result === 'string' ? result : (JSON.stringify(result) ?? ''),
            },
          ],
        }
  if (Buffer.byteLength(JSON.stringify(normalized)) > limit)
    normalized = {
      isError: normalized.isError,
      cancelled: normalized.cancelled === true || undefined,
      exitCode: normalized.exitCode,
      outputTruncated: true,
      content: [
        {
          type: 'text',
          text: 'Tool result exceeded task storage limit; narrow the command output.',
        },
      ],
    }
  return { ...normalized, resultType: 'complete' }
}
