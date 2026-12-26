import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { findMatchingUserDenyRule } from './user-deny-rules'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-tool-name-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

it.each([
  ['mcp__user-tools__LspHover', 'LspHover'],
  ['mcp__bridge_more__LspHover', 'LspHover'],
  ['mcp__bridge__LspHover', 'LspHover'],
  ['mcp_bridge_LspHover', 'LspHover'],
  ['mcp__bridge_interactive__AskUserQuestion', 'AskUserQuestion'],
  ['mcp__bridge_more__Lsp*', 'LspHover'],
])('a rule written as %s denies %s on every engine', (rule, tool) => {
  const cwd = fs.mkdtempSync(path.join(root, 'project-'))
  fs.mkdirSync(path.join(cwd, '.claude'))
  fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: [rule] } }))
  const check = (name: string) => findMatchingUserDenyRule(name, {}, cwd, { homeDir: root })
  expect(check(tool)).toBe(rule)
  expect(check('ShowWidget')).toBeNull()
})
