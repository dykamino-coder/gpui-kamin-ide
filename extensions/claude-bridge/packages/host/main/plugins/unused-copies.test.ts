import fs from 'node:fs'
import { expect, it } from 'vitest'
import { testHome } from '../sources/home.test-support'
import { removeUnusedCopies } from './unused-copies'

const { at, put } = testHome()
const cache = '.kbridge/plugins/cache/shop/lint'
const list = (...copies: string[]) => put('.kbridge/plugins/installed_plugins.json',
  { version: 2, plugins: { 'lint@shop': copies.map((copy) => ({ installPath: at(`${cache}/${copy}`) })) } })
const copies = () => fs.readdirSync(at(cache)).sort()
const daysLater = (copy: string, days: number) => {
  const then = new Date(Date.now() - days * 24 * 60 * 60_000)
  fs.utimesSync(at(`${cache}/${copy}/.kbridge-unused`), then, then)
}

it('removes a copy that nothing names a week after it was first seen so, and no other', async () => {
  for (const copy of ['1.0', '2.0', '.staging-x']) put(`${cache}/${copy}/plugin.json`, {})
  list('2.0')
  await removeUnusedCopies()
  daysLater('1.0', 6)
  await removeUnusedCopies()
  expect(copies()).toEqual(['.staging-x', '1.0', '2.0'])
  daysLater('1.0', 8)
  await removeUnusedCopies()
  expect(copies()).toEqual(['.staging-x', '2.0'])
  expect(fs.readdirSync(at(`${cache}/2.0`))).toEqual(['plugin.json'])
})

it('counts anew for a copy that was named again meanwhile', async () => {
  put(`${cache}/1.0/plugin.json`, {})
  list()
  await removeUnusedCopies()
  daysLater('1.0', 8)
  list('1.0')
  await removeUnusedCopies()
  list()
  await removeUnusedCopies()
  expect(copies()).toEqual(['1.0'])
})

it.each(['{"version":2,', { version: 1, plugins: {} }])('removes nothing when the list tells nothing: %j', async (text) => {
  put(`${cache}/1.0/plugin.json`, {})
  list()
  await removeUnusedCopies()
  daysLater('1.0', 8)
  put('.kbridge/plugins/installed_plugins.json', text)
  await removeUnusedCopies().catch(() => {})
  expect(copies()).toEqual(['1.0'])
})

it('leaves a plugin alone that lies in the cache in another way', async () => {
  put('.kbridge/plugins/cache/kit/skills/one/SKILL.md', 'x')
  put('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: { 'kit@local': [{ installPath: at('.kbridge/plugins/cache/kit') }] } })
  await removeUnusedCopies()
  expect(fs.readdirSync(at('.kbridge/plugins/cache/kit/skills/one'))).toEqual(['SKILL.md'])
})

it('knows a copy by a list written where the same home has another path, and leaves linked folders alone', async () => {
  put(`${cache}/1.0/plugin.json`, {})
  put('checkout/plugin.json', {})
  fs.symlinkSync(at('checkout'), at(`${cache}/dev`), 'junction')
  put('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: { 'lint@shop': [{ installPath: 'D:\\home\\.kbridge\\plugins\\cache\\shop\\lint\\1.0' }] } })
  await removeUnusedCopies()
  expect(fs.readdirSync(at(`${cache}/1.0`))).toEqual(['plugin.json'])
  expect(fs.readdirSync(at('checkout'))).toEqual(['plugin.json'])
})
