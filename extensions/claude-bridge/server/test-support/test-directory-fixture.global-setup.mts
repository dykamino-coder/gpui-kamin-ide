import fs from 'node:fs'
import type { TestProject } from 'vitest/node'
import setup from './test-directory.global-setup.mts'

export default function fixtureSetup(project: TestProject): () => Promise<void> {
  const cleanup = setup(project)
  return async () => {
    const created = fs.readFileSync(process.env.BRIDGE_DIRECTORY_RECORDS!, 'utf8').trim().split('\n')
    const remaining = created.filter((directory) => fs.existsSync(directory))
    const crashed = process.env.BRIDGE_DIRECTORY_FIXTURE === 'crashing'
    const completedFileCleanup = crashed ? remaining.length > 0 : remaining.length === 0
    await cleanup()
    if (!completedFileCleanup)
      throw new Error(`Unexpected per-file cleanup before runner teardown: ${remaining.length}`)
    console.info(`File cleanup or crash recovery: ${completedFileCleanup}`)
  }
}
