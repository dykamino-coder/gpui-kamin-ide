import { describe, expect, it } from 'vitest'
import { MarkdownCache } from './markdown-cache'

describe('markdown cache memory budget', () => {
  it('bounds retained input and expanded HTML across a long history', () => {
    const cache = new MarkdownCache(1024)
    for (let i = 0; i < 10000; i++) {
      cache.set(`message ${i}`, '<span>content</span>'.repeat(10))
      expect(cache.retainedBytes).toBeLessThanOrEqual(1024)
    }
    expect(cache.get('message 0')).toBeUndefined()
    expect(cache.get('message 9999')).toBeDefined()
  })

  it('keeps recently used entries and bypasses oversized HTML', () => {
    const cache = new MarkdownCache(40, 2)
    cache.set('a', 'one')
    cache.set('b', 'two')
    cache.get('a')
    cache.set('c', 'three')
    expect(cache.get('b')).toBeUndefined()
    cache.set('large', 'x'.repeat(30))
    expect(cache.get('large')).toBeUndefined()
    expect(cache.get('a')).toBe('one')
    cache.set('a', 'updated')
    expect(cache.retainedBytes).toBe(28)
  })
})
