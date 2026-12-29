// Validators name the failing field but never include its value: frames carry
// conversation text.
export class SubmissionContractError extends Error {
  constructor(
    /** Dotted path of the field that failed (`navigation.detail`), empty for the frame itself. */
    readonly field = '',
    /** `value`: a value outside the field's known set (a newer peer's value);
     *  `shape`: a missing field or a value of the wrong type. */
    readonly kind: 'value' | 'shape' = 'shape',
  ) {
    super(field ? `Invalid submission contract: ${field}` : 'Invalid submission contract')
    this.name = 'SubmissionContractError'
  }
}

export function invalid(kind: 'value' | 'shape' = 'shape'): never {
  throw new SubmissionContractError('', kind)
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}

export function string(value: unknown): string {
  return typeof value === 'string' ? value : invalid()
}

export function boolean(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid()
}

export function timestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : invalid()
}

export function oneOf<const T extends readonly (string | number)[]>(...values: T) {
  return (value: unknown): T[number] => values.includes(value as T[number]) ? value as T[number] : invalid('value')
}

export function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return invalid()
  return value.map(string)
}

export function required<T>(read: (value: unknown) => T) {
  return { read, required: true as const }
}

export function optional<T>(read: (value: unknown) => T) {
  return { read, required: false as const }
}

/** An optional annotation whose malformed value is dropped instead of refusing
 *  the frame: the frame still means what it says without it, and the 1.0.179
 *  peer it came from accepted it the same way. */
export function droppable<T>(read: (value: unknown) => T) {
  return { read, required: false as const, dropInvalid: true }
}

// A required field that is added or changed makes the type check ask for the schema too.
export type Schema<T> = {
  [K in keyof T]-?: {
    read: (value: unknown) => Exclude<T[K], undefined>
    required: undefined extends T[K] ? false : true
    dropInvalid?: boolean
  }
}

function at(key: string, error: unknown): SubmissionContractError {
  if (!(error instanceof SubmissionContractError)) throw error
  return new SubmissionContractError(error.field ? `${key}.${error.field}` : key, error.kind)
}

/** Read `value` by `schema`; keys the schema does not name are left out.
 *  With `dropped`, the reader is tolerant: an optional field that fails is
 *  left out and its path recorded there instead of refusing the frame. */
export function shape<T>(value: unknown, schema: Schema<T>, dropped?: string[]): T {
  const source = object(value)
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(schema) as Array<keyof T & string>) {
    const rule = schema[key]
    const item = source[key]
    if (item === undefined) {
      if (rule.required) throw new SubmissionContractError(key)
      continue
    }
    try {
      result[key] = rule.read(item)
    } catch (error) {
      const failure = at(key, error)
      if (rule.required) throw failure
      if (dropped) dropped.push(failure.field)
      else if (!rule.dropInvalid) throw failure
    }
  }
  return result as T
}
