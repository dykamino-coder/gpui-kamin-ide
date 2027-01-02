import { expect, it } from 'vitest'
import { dictated } from './dictated'

it('keeps every word of the person and drops only what the recognizer says over silence', () => {
  expect(dictated(' Покажи ошибку «речь не распознана» ')).toBe('Покажи ошибку «речь не распознана»')
  expect(dictated('Добавь в конец: продолжение следует...')).toBe('Добавь в конец: продолжение следует...')
  for (const silence of ['Продолжение следует...', 'No speech detected.', 'Субтитры создавал DimaTorzok', ' '])
    expect(dictated(silence)).toBe('')
  expect(dictated('Открой файл. Субтитры сделал DimaTorzok')).toBe('Открой файл.')
})