// Фильтр удаления истории запросов (INC-2026-0016).
//
// Удаление с фильтром «пользователь + ошибки» когда-то стирало ВСЮ историю и
// метрики пользователя, а не совпавшее. Поэтому фильтр, который исполнить
// честно нельзя, отвергается с внятной причиной: молча проигнорированный
// фильтр в запросе на УДАЛЕНИЕ — это и есть потеря данных.

export type ParsedDeleteFilter = { ok: true; value: { userName: string } } | { ok: false; error: string }

/** Ни статус, ни конечная точка записей телеметрии отдельными полями не
 *  хранятся, поэтому предикат по ним в удаление не превращается. */
function rejectUnsupported(q: Record<string, string | undefined>): string | null {
  if (q.status !== undefined && q.status !== '') return 'status filtering is not supported by the request history'
  if (q.endpoint !== undefined && q.endpoint !== '' && q.endpoint !== 'anthropic') {
    return `unknown endpoint "${q.endpoint}"; the request history only records "anthropic"`
  }
  return null
}

/** Без имени пользователя удалять нечего: фильтр, который ничего не сужает,
 *  раньше приводил к стиранию всего набора. */
export function parseDeleteFilter(q: Record<string, string | undefined>): ParsedDeleteFilter {
  const unsupported = rejectUnsupported(q)
  if (unsupported) return { ok: false, error: unsupported }
  if (q.userName === undefined || q.userName === '') {
    return { ok: false, error: 'userName is required; use the clear-all endpoint to remove everything' }
  }
  return { ok: true, value: { userName: q.userName } }
}
