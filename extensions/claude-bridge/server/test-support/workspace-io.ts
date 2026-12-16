import { execFileSync } from 'node:child_process'
import { homeEnvironment } from '../../packages/test-support/home-env.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import type { Call } from './workspace-tools'

export async function verifyWorkspaceIo(
  project: string,
  home: string,
  call: Call,
  post: (method: string, params: unknown, id?: number) => Promise<Response>,
) {
  const start = performance.now()
  let id = 4000
  async function check(name: string, args: Record<string, unknown>, error = false) {
    const reply = await call(id++, name, args)
    const text = reply.content[0]!.text
    expect(!!reply.isError, name + ' ' + text.slice(0, 200)).toBe(error)
    return text
  }
  function git(...args: string[]) {
    return execFileSync('git', args, {
      cwd: project,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...homeEnvironment(home),
        GIT_CONFIG_NOSYSTEM: '1',
      },
    }).trim()
  }
  git('init', '-b', 'main')
  // The fixture disables system config. Its separate Bridge client can inherit
  // Git for Windows' autocrlf, so pin the same checkout bytes in this repo.
  git('config', '--local', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(project, 'seed.txt'), 'original\n')
  git('add', 'seed.txt')
  git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'seed')
  const foreign = path.join(project, 'other')
  git('worktree', 'add', '--quiet', '-b', 'other', foreign, 'HEAD')
  const sentinel = path.join(foreign, 'seed.txt')
  fs.writeFileSync(sentinel, 'unsaved changes')
  const dir = path.join(project, '.claude', 'worktrees')
  const target = path.join(dir, 'scratch')
  const folder = path.dirname(dir)
  fs.mkdirSync(folder, { recursive: true })
  fs.symlinkSync(foreign, dir, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    await check('EnterWorktree', { name: 'redirected' }, true)
    expect(fs.existsSync(path.join(foreign, 'redirected'))).toBe(false)
  } finally {
    fs.unlinkSync(dir)
  }
  for (const name of ['../other', 42]) await check('EnterWorktree', { name }, true)
  expect(await check('EnterWorktree', { name: 'scratch' })).toContain('Branch: worktree/scratch')
  await check('EnterWorktree', { name: 'scratch' }, true)
  const file = path.join(target, 'seed.txt')
  expect(await check('Read', { file_path: file })).toContain('original')
  await check('Edit', { file_path: file, old_string: 'original', new_string: 'changed' })
  expect(fs.readFileSync(file, 'utf8')).toContain('changed')
  for (const bad of [foreign, project, path.relative(project, target), path.join(dir, 'missing'), 42]) {
    await check('ExitWorktree', { path: bad }, true)
  }
  expect(fs.readFileSync(sentinel, 'utf8')).toBe('unsaved changes')
  const independent = path.join(dir, 'independent')
  git('worktree', 'add', '--quiet', '-b', 'independent', independent, 'HEAD')
  await check('ExitWorktree', { path: independent }, true)
  expect(fs.existsSync(path.join(independent, 'seed.txt'))).toBe(true)
  expect(await check('ExitWorktree', { path: target }, true)).toContain('local changes')
  expect(fs.readFileSync(file, 'utf8')).toContain('changed')
  await check('Edit', { file_path: file, old_string: 'changed', new_string: 'original' })
  expect(fs.readFileSync(file, 'utf8')).toBe('original\n')
  expect(git('-C', target, 'status', '--porcelain')).toBe('')
  await check('ExitWorktree', { path: target })
  expect(fs.existsSync(target)).toBe(false)
  expect(git('rev-parse', 'worktree/scratch')).toBe(git('rev-parse', 'HEAD'))
  expect(fs.readFileSync(path.join(project, 'seed.txt'), 'utf8')).toBe('original\n')
  const gitMs = performance.now() - start

  const request = (route: string) => ({ url: 'https://203.0.113.11/' + route, prompt: 'read' })
  expect(await check('WebFetch', request('go'))).toContain('# Пример')
  for (const [route, expected] of [
    ['blocked', 'blocked address'],
    ['loop', 'Too many redirects'],
    ['deny', 'HTTP 403'],
    ['huge', 'too large'],
  ] as const) {
    const text = await check('WebFetch', request(route), true)
    expect(text).toContain(expected)
    expect(text).not.toContain('private')
  }
  const waiting = await post('tools/call', { name: 'WebFetch', arguments: request('slow') }, id)
  await expect.poll(() => fs.existsSync(path.join(project, 'fetch-started')), { timeout: 2500 }).toBe(true)
  const cancel = performance.now()
  await (await post('notifications/cancelled', { requestId: id })).text()
  expect(await waiting.text()).toContain('Interrupted by user')
  await expect.poll(() => fs.existsSync(path.join(project, 'abort-seen')), { timeout: 2500 }).toBe(true)
  console.log(JSON.stringify({ ioMs: performance.now() - start, gitMs, cancelMs: performance.now() - cancel }))
}
