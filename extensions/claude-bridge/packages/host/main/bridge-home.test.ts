import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

/** A path from the person's home to Claude Code's files, built on the spot. */
const BUILT = /(?:homedir\(\)|\bhome(?:Dir)?)\s*,\s*['"`]\.claude/

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.ts$/.test(entry.name) && !/\.test\.ts$|fixture|test-support/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
}

/** The same from the folder of a project, which may be the home folder. */
const BUILT_IN_PROJECT = /(?:cwd|[pP]rojectPath|folder|\bat)\s*,\s*['`]\.claude['`]/

it('is the only module that builds a path to the files of Claude Code', () => {
  const root = import.meta.dirname
  const found = sources(root).filter((file) => BUILT.test(fs.readFileSync(file, 'utf-8')))
  expect(found.map((file) => path.relative(root, file))).toEqual(['bridge-home.ts'])
  const inProjects = sources(root).filter((file) => BUILT_IN_PROJECT.test(fs.readFileSync(file, 'utf-8')))
  expect(inProjects.map((file) => path.relative(root, file))).toEqual(['bridge-home.ts'])
})
