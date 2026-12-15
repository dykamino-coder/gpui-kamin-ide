type Field = { type?: string }

export function schemaAnswer(properties: Record<string, Field> | undefined,
  values: Record<string, string>): Record<string, unknown> {
  const answer: Record<string, unknown> = Object.create(null)
  for (const [key, field] of Object.entries(properties ?? {})) {
    const raw = values[key] ?? ''
    if (field?.type === 'boolean') {
      if (raw === 'true' || raw === 'false') answer[key] = raw === 'true'
    } else if (field?.type === 'integer' || field?.type === 'number') {
      if (!raw.trim()) continue
      const number = Number(raw)
      const valid = field.type === 'integer' ? Number.isSafeInteger(number) : Number.isFinite(number)
      answer[key] = valid ? number : raw
    } else {
      answer[key] = raw
    }
  }
  return answer
}
