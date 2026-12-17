import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import type { ToolCallContext } from '../executor'
import { errorResult, textResult } from '@kamin/bridge-host/main/mcp/tool-result'
export type McpResult = ReturnType<typeof textResult>

const git = promisify(execFile)
const validName = /^[a-zA-Z0-9_-]+$/

async function runGitLocal(args: string[], cwd: string, timeout = 30_000) {
  // Never let an inherited hook environment select a different repository.
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key)) delete env[key]
  }
  const { stdout } = await git('git', args, { cwd, env, windowsHide: true, timeout, encoding: 'utf8' })
  return stdout.replace(/\r?\n$/, '')
}

async function getGitRoot(cwd?: string): Promise<string> {
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('A project directory is required')
  const root = await runGitLocal(['rev-parse', '--show-toplevel'], cwd, 5000)
  if (!path.isAbsolute(root)) throw new Error('Not inside a git repository.')
  return path.resolve(root)
}

async function checkDirectory(dir: string, create = false) {
  if (create) {
    try { await fs.mkdir(dir) } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  const stat = await fs.lstat(dir)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Expected an ordinary worktree directory')
}

// Check each parent before descending so mkdir never follows an existing junction.
async function worktreesDirectory(root: string, create: boolean) {
  const base = path.join(root, '.claude')
  await checkDirectory(base, create)
  const dir = path.join(base, 'worktrees')
  await checkDirectory(dir, create)
  return dir
}

export async function exitWorktree(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  if (typeof input.path !== 'string' || !path.isAbsolute(input.path) || input.path.split(/[\\/]/).includes('..')) {
    return errorResult('An absolute worktree path is required')
  }
  if (input.force !== undefined && typeof input.force !== 'boolean') return errorResult('force must be a boolean')
  const target = path.resolve(input.path)
  if (!validName.test(path.basename(target))) return errorResult('Invalid worktree name')
  try {
    const root = await getGitRoot(context?.cwd)
    const dir = await worktreesDirectory(root, false)
    if (path.relative(dir, path.dirname(target)) !== '') return errorResult('Expected a worktree under .claude/worktrees')
    await checkDirectory(target)
    // The directory can also contain a worktree created outside Bridge.
    context?.signal?.throwIfAborted()
    const expected = 'worktree/' + path.basename(target)
    const wrongBranch = 'Worktree is not on the branch created by EnterWorktree'
    if (input.force === true) {
      const ref = await runGitLocal(['symbolic-ref', '--quiet', 'HEAD'], target, 5000)
      if (ref !== 'refs/heads/' + expected) return errorResult(wrongBranch)
    } else {
      // Git's own clean check can overlook ignored files. Check those and
      // branch identity in one process, then retain Git's check at removal.
      const status = await runGitLocal(['status', '--porcelain=v2', '-z', '--branch', '--no-ahead-behind',
        '--ignored=matching', '--untracked-files=normal', '--ignore-submodules=none'], target)
      const records = status.split('\0')
      if (!records.includes('# branch.head ' + expected)) return errorResult(wrongBranch)
      if (records.some(row => row && !row.startsWith('# '))) {
        return errorResult('Worktree contains local changes or untracked or ignored files. Save them before removal.')
      }
    }
    context?.signal?.throwIfAborted()
    await runGitLocal(['worktree', 'remove', ...(input.force ? ['--force'] : []), '--', target], root)
    return textResult('Removed worktree: ' + target)
  } catch (err) {
    return errorResult('Failed to remove worktree: ' + (err instanceof Error ? err.message : String(err)))
  }
}

export async function enterWorktree(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const name = input.name === undefined ? `worktree-${crypto.randomBytes(4).toString('hex')}` : input.name

  // Validate worktree name to prevent command injection
  if (typeof name !== 'string' || !validName.test(name)) {
    return errorResult('Invalid worktree name — only alphanumeric characters, hyphens, and underscores are allowed')
  }

  try {
    const gitRoot = await getGitRoot(context?.cwd)
    const worktreesDir = await worktreesDirectory(gitRoot, true)
    const worktreePath = path.join(worktreesDir, name)
    try {
      await fs.lstat(worktreePath)
      return errorResult('Worktree already exists at ' + worktreePath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const branchName = 'worktree/' + name
    context?.signal?.throwIfAborted()
    await runGitLocal(['worktree', 'add', '-b', branchName, '--', worktreePath, 'HEAD'], gitRoot)
    await checkDirectory(worktreePath)

    return textResult(
      `Created worktree at: ${worktreePath}\n` +
      `Branch: ${branchName}\n` +
      `Based on: HEAD`
    )
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return errorResult(`Failed to create worktree: ${msg}`)
  }
}
