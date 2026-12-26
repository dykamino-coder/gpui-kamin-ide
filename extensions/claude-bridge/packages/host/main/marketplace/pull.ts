import { runGit } from '../lib/git-async'

/** Brings a checkout to what its remote has now; true when that is another
 *  commit. A checkout with work of its own stays as it is, and this rejects. */
export async function pullCheckout(cwd: string): Promise<boolean> {
  const git = async (...args: string[]) => (await runGit(args, { cwd, timeoutMs: 60_000 })).stdout.trim()
  await git('fetch', '--quiet')
  const head = await git('rev-parse', 'HEAD')
  try {
    await git('merge', '--ff-only', '@{upstream}')
  } catch (error) {
    // The author replaced the history. The commit here was the remote's once,
    // so nothing is lost by leaving it; --keep refuses to touch edited files.
    const shared = await git('merge-base', '--fork-point', '@{upstream}', 'HEAD').catch(() => '')
    if (shared !== head) throw error
    await git('reset', '--keep', '@{upstream}')
  }
  return head !== await git('rev-parse', 'HEAD')
}
