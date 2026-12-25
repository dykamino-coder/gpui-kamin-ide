import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

export function checkTestPrerequisites() {
  const required = readFileSync(new URL('../../../../.node-version', import.meta.url), 'utf8').trim()
  if (Number(process.versions.node.split('.')[0]) !== Number(required.split('.')[0])) {
    throw new Error(
      `Bridge tests require Node ${required} (server image); running ${process.versions.node}. Select the repository Node version before starting tests.`,
    )
  }
  const dashboard = createRequire(new URL('../src/ui/package.json', import.meta.url))
  try {
    dashboard.resolve('@preact/signals')
    dashboard.resolve('vite')
  } catch {
    throw new Error(
      'Bridge tests include the dashboard. Install its dependencies first: npm --prefix src/ui ci (from server/).',
    )
  }
}

checkTestPrerequisites()
