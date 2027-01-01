/** How Bridge tells an object with fields from everything else in unknown data:
 *  null and arrays are not one. */
export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** The same data as an object with fields, or nothing. */
export const recordOf = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined)
