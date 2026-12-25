/** A tool result's leading "Created At:" / "Completed At:" lines (GENERIC steps). */
const STEP_TIMES = /^(?:(?:Created|Completed) At: [^\n]*\n)+/
export const withoutStepTimes = (content: string): string => content.replace(STEP_TIMES, '')

/** When the tool of a result ended. The step's own `created_at` is when it began. */
export function stepCompletedAt(content: string): string | undefined {
  const at = /^Completed At: ([^\n]*)$/m.exec(STEP_TIMES.exec(content)?.[0] ?? '')?.[1]
  return at && Number.isFinite(Date.parse(at)) ? at : undefined
}
