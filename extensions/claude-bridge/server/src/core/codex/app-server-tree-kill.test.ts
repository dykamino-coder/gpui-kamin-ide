// Stopping codex goes through the one tree-ending mechanism (packages/host/process-tree.ts).
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, it, vi } from 'vitest'

const endProcessTree = vi.hoisted(() => vi.fn(async () => ({ tree: true, via: 'tree' as const })))
vi.mock('@kamin/bridge-host/process-tree', () => ({ endProcessTree }))

const { killProcessTree } = await import('./app-server')

it('stops the app-server tree through the shared mechanism', () => {
  const child = { pid: 4242 } as ChildProcessWithoutNullStreams
  killProcessTree(child)
  expect(endProcessTree).toHaveBeenCalledExactlyOnceWith(child)
})
