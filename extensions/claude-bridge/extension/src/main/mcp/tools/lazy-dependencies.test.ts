import { expect, it, vi } from 'vitest'

const loaded = vi.hoisted(() => new Set<string>())
vi.mock('turndown', async original => {
  loaded.add('turndown')
  return original()
})
vi.mock('fast-glob', async original => {
  loaded.add('fast-glob')
  return original()
})

it('keeps the DOM converter and fallback walker off the ordinary tool loading path', async () => {
  const { convertHtml } = await import('@kamin/bridge-host/main/mcp/tools/web-html')
  await import('./file-system')
  expect([...loaded]).toEqual([])
  expect(await convertHtml('<div>'.repeat(200) + 'visible' + '</div>'.repeat(200))).toBe('visible')
  expect([...loaded]).toEqual([])
  const cancelled = new AbortController()
  const pending = convertHtml('<h1>Cancelled</h1>', cancelled.signal)
  cancelled.abort(new Error('stop during import'))
  await expect(pending).rejects.toThrow('stop during import')
  expect(await convertHtml('<h1>Heading</h1>')).toBe('# Heading')
  expect([...loaded]).toEqual(['turndown'])
})
