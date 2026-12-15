// Валидаторы не включают значения полей в ошибку: здесь бывают тексты бесед.
export class SubmissionContractError extends Error {
  constructor() {
    super('Invalid submission contract')
    this.name = 'SubmissionContractError'
  }
}

export function invalid(): never {
  throw new SubmissionContractError()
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
  return (value: unknown): T[number] => values.includes(value as T[number]) ? value as T[number] : invalid()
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

// Добавление/изменение обязательного поля требует обновить схему при typecheck.
export type Schema<T> = {
  [K in keyof T]-?: {
    read: (value: unknown) => Exclude<T[K], undefined>
    required: undefined extends T[K] ? false : true
    dropInvalid?: boolean
  }
}

export function shape<T>(value: unknown, schema: Schema<T>): T {
  const source = object(value)
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(schema) as Array<keyof T & string>) {
    const rule = schema[key]
    const item = source[key]
    if (item === undefined) {
      if (rule.required) invalid()
    } else if (rule.dropInvalid) {
      try {
        result[key] = rule.read(item)
      } catch (error) {
        if (!(error instanceof SubmissionContractError)) throw error
      }
    } else {
      result[key] = rule.read(item)
    }
  }
  return result as T
}
