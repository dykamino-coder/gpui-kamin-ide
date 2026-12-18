import fs from 'node:fs/promises'
import path from 'node:path'

// Rootless image layers contain subordinate-UID files. The test-home exit
// handler runs outside Podman's user namespace and cannot remove those files.
// Remove only this run's private graph root, after removing its container.
export async function releaseBrowserStorage(run, home) {
  const info = run(['info', '--format', '{{.Store.GraphRoot}}'], { encoding: 'utf8', stdio: 'pipe' })
  if (info.error || info.status !== 0) throw new Error('Could not locate private browser image storage')
  const root = await fs.realpath(info.stdout.trim())
  const relative = path.relative(await fs.realpath(home), root)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Refusing ownership changes outside the isolated browser HOME')
  }
  // Evidence of the cause, before restoring ownership; never inspect a real
  // operator graph root or print container environment/configuration.
  const mapped = run(['unshare', 'find', root, '-xdev', '!', '-uid', '0', '-printf', '%U %m %p\n', '-quit'], { encoding: 'utf8', stdio: 'pipe' })
  if (mapped.error || mapped.status !== 0) throw new Error('Could not inspect private image ownership')
  console.log(`Browser private storage mapped owner: ${mapped.stdout.trim() || 'none'}`)
  const restored = run(['unshare', 'chown', '-R', '0:0', '--', root])
  if (restored.error || restored.status !== 0) throw new Error('Could not restore private browser image ownership')
  const modes = run(['unshare', 'find', root, '-xdev', '-type', 'd', '!', '-perm', '-u=rwx', '-printf', '%m %p\n', '-quit'], { encoding: 'utf8', stdio: 'pipe' })
  if (modes.error || modes.status !== 0) throw new Error('Could not inspect private image permissions')
  console.log(`Browser private storage restricted directory: ${modes.stdout.trim() || 'none'}`)
  const writable = run(['unshare', 'chmod', '-R', 'u+rwX', '--', root])
  if (writable.error || writable.status !== 0) throw new Error('Could not restore private browser image permissions')
  // Do this before the exit listener, so a cleanup failure fails the CI step.
  await fs.rm(root, { recursive: true, force: true })
  console.log('Browser private image storage removed')
}
