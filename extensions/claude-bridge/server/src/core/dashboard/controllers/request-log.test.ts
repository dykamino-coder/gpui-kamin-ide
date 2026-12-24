import { describe, expect, it } from 'vitest'

import { parseDeleteFilter } from './request-log'

/**
 * INC-2026-0016: удаление с фильтром «пользователь + ошибки» стирало ВСЮ
 * историю и метрики пользователя. Молчаливо проигнорированный фильтр в запросе
 * на удаление и есть потеря данных, поэтому непосильный фильтр обязан быть
 * отвергнут, а не исполнен наполовину.
 */

describe('INC-2026-0016: разбор фильтра удаления', () => {
  it('фильтр по статусу отвергается — иначе он стирает лишнее', () => {
    // Ровно полевой случай карточки: «пользователь + ошибки» сужало только
    // устаревшую таблицу, а затем стирало ВСЕ события и метрики пользователя.
    const parsed = parseDeleteFilter({ userName: 'пользователь-1', status: 'error' })

    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.error).toContain('status filtering is not supported')
  })

  it('незнакомая конечная точка отвергается', () => {
    const parsed = parseDeleteFilter({ userName: 'пользователь-1', endpoint: 'openai' })

    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.error).toContain('openai')
  })

  it('удаление без имени пользователя отвергается', () => {
    // Фильтр, который ничего не сужает, — это запрос «удали всё» под видом
    // выборочного удаления.
    expect(parseDeleteFilter({}).ok).toBe(false)
    expect(parseDeleteFilter({ endpoint: 'anthropic' }).ok).toBe(false)
  })

  it('удаление по одному лишь пользователю принимается', () => {
    const parsed = parseDeleteFilter({ userName: 'пользователь-1' })

    expect(parsed).toEqual({ ok: true, value: { userName: 'пользователь-1' } })
  })
})
