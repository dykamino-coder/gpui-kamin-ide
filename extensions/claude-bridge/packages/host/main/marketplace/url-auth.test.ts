import { expect, it } from 'vitest'
import { displaySource, marketplaceAddress, redactUrlsInText } from './url-auth'

const git = (url: string) => ({ source: 'git', url })

it.each([
  [{ source: 'github', repo: 'owner/repo' }, 'owner/repo'],
  [git('https://git.example.test/team/tools.git'), 'https://git.example.test/team/tools.git'],
  [git('https://oauth2:hush@git.example.test/team/tools.git'), 'https://git.example.test/team/tools.git'],
  [git('https://hush@git.example.test/team/tools.git'), 'https://git.example.test/team/tools.git'],
  [git('https://git.example.test/team/tools.git?private_token=hush#main'), 'https://git.example.test/team/tools.git'],
  [git('git@git.example.test:team/tools.git'), 'git@git.example.test:team/tools.git'],
  [{ source: 'directory', path: '/work/tools' }, '/work/tools'],
  [undefined, ''],
])('names the address of a marketplace without what signs in to it: %j', (source, address) => {
  expect(marketplaceAddress(source)).toBe(address)
})

it('hides a token that stands in place of the user name', () => {
  expect(displaySource(git('https://hush@git.example.test/a.git')).url).toBe('https://***@git.example.test/a.git')
  expect(displaySource(git('ssh://git@git.example.test/a.git')).url).toBe('ssh://git@git.example.test/a.git')
  expect(redactUrlsInText('unable to access https://hush@one.test/a and https://me:hush@two.test/b'))
    .toBe('unable to access https://***@one.test/a and https://me:***@two.test/b')
})
