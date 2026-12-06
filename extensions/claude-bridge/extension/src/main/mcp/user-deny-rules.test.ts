import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearUserDenyRuleCache, findMatchingUserDenyRule } from './user-deny-rules'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-deny-rules-'))
  tempDirs.push(dir)
  return dir
}

function writeSettings(dir: string, fileName: string, deny: string[]): string {
  const claudeDir = path.join(dir, '.claude')
  fs.mkdirSync(claudeDir, { recursive: true })
  const file = path.join(claudeDir, fileName)
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny } }), 'utf8')
  return file
}

afterEach(() => {
  clearUserDenyRuleCache()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('user-deny-rules', () => {
  it('matches relative, nested, home, and absolute Read/Edit deny rules', () => {
    const home = makeTempDir()
    const cwd = makeTempDir()
    writeSettings(home, 'settings.json', ['Read(~/private/*)', 'Read(secret.txt)'])
    writeSettings(cwd, 'settings.json', ['Read(**/restricted.txt)', 'Edit(./.env)'])
    writeSettings(cwd, 'settings.local.json', ['Write(secrets/**)'])

    const opts = { homeDir: home }
    expect(findMatchingUserDenyRule('Read', { file_path: path.join(cwd, 'secret.txt') }, cwd, opts)).toBe(
      'Read(secret.txt)',
    )
    expect(findMatchingUserDenyRule('mcp__bridge__Read', { file_path: path.join(cwd, 'a', 'b', 'restricted.txt') }, cwd, opts)).toBe(
      'Read(**/restricted.txt)',
    )
    expect(findMatchingUserDenyRule('Read', { file_path: path.join(home, 'private', 'key.pem') }, cwd, opts)).toBe(
      'Read(~/private/*)',
    )
    expect(findMatchingUserDenyRule('Edit', { file_path: path.join(cwd, '.env') }, cwd, opts)).toBe('Edit(./.env)')
    expect(findMatchingUserDenyRule('Write', { file_path: path.join(cwd, 'secrets', 'token.json') }, cwd, opts)).toBe(
      'Write(secrets/**)',
    )
    expect(findMatchingUserDenyRule('Read', { file_path: path.join(cwd, 'README.md') }, cwd, opts)).toBeNull()
  })

  it('matches Windows paths case-insensitively with backslashes', () => {
    const home = makeTempDir()
    const cwd = 'C:\\Users\\Dev\\Project'
    const settingsFile = writeSettings(home, 'settings.json', ['Read(//c/Secrets/**)', 'Read(secret.txt)'])
    const opts = { homeDir: home, settingsFiles: [settingsFile] }

    expect(findMatchingUserDenyRule('Read', { file_path: 'C:\\secrets\\api.key' }, cwd, opts)).toBe('Read(//c/Secrets/**)')
    expect(findMatchingUserDenyRule('Read', { file_path: 'c:\\users\\dev\\project\\sub\\SECRET.TXT' }, cwd, opts)).toBe(
      'Read(secret.txt)',
    )
    expect(findMatchingUserDenyRule('Read', { file_path: 'C:\\Users\\Dev\\Project\\src\\index.ts' }, cwd, opts)).toBeNull()
  })

  it('matches Bash prefix (:*) and glob rules, WebFetch domain rules, and bare tool names', () => {
    const home = makeTempDir()
    const cwd = makeTempDir()
    writeSettings(home, 'settings.json', [
      'Bash(rm -rf:*)',
      'Bash(git push --force*)',
      'WebFetch(domain:evil.example)',
      'NotebookEdit',
    ])
    const opts = { homeDir: home }

    expect(findMatchingUserDenyRule('Bash', { command: 'rm -rf /tmp/test' }, cwd, opts)).toBe('Bash(rm -rf:*)')
    expect(findMatchingUserDenyRule('Bash', { command: 'rm -rf' }, cwd, opts)).toBe('Bash(rm -rf:*)')
    expect(findMatchingUserDenyRule('Bash', { command: 'rm -rfi /tmp/test' }, cwd, opts)).toBeNull()
    expect(findMatchingUserDenyRule('Bash', { command: 'git push --force origin main' }, cwd, opts)).toBe(
      'Bash(git push --force*)',
    )
    expect(findMatchingUserDenyRule('WebFetch', { url: 'https://sub.evil.example/data' }, cwd, opts)).toBe(
      'WebFetch(domain:evil.example)',
    )
    expect(findMatchingUserDenyRule('WebFetch', { url: 'https://good.example/data' }, cwd, opts)).toBeNull()
    expect(findMatchingUserDenyRule('NotebookEdit', { notebook_path: 'a.ipynb' }, cwd, opts)).toBe('NotebookEdit')
  })

  it('refreshes cached rules when settings.json changes on disk', () => {
    const home = makeTempDir()
    const cwd = makeTempDir()
    const file = writeSettings(cwd, 'settings.json', ['Read(alpha.txt)'])
    const opts = { homeDir: home }

    expect(findMatchingUserDenyRule('Read', { file_path: path.join(cwd, 'alpha.txt') }, cwd, opts)).toBe(
      'Read(alpha.txt)',
    )
    expect(findMatchingUserDenyRule('Read', { file_path: path.join(cwd, 'beta.txt') }, cwd, opts)).toBeNull()

    fs.writeFileSync(file, JSON.stringify({ permissions: { deny: ['Read(beta.txt)', 'Read(gamma.txt)'] } }), 'utf8')
    expect(findMatchingUserDenyRule('Read', { file_path: path.join(cwd, 'alpha.txt') }, cwd, opts)).toBeNull()
    expect(findMatchingUserDenyRule('Read', { file_path: path.join(cwd, 'beta.txt') }, cwd, opts)).toBe(
      'Read(beta.txt)',
    )
  })

  it('applies Read(...) deny rules to Read, Grep, and Glob and Edit(...) to Edit, Write, and NotebookEdit', () => {
    const home = makeTempDir()
    const cwd = makeTempDir()
    writeSettings(cwd, 'settings.json', ['Read(./.env)', 'Edit(config/**)'])
    const opts = { homeDir: home }
    const envPath = path.join(cwd, '.env')
    const cfgPath = path.join(cwd, 'config', 'prod.json')

    // Read group: Read, Grep (by path or glob), Glob (by path or pattern)
    expect(findMatchingUserDenyRule('Read', { file_path: envPath }, cwd, opts)).toBe('Read(./.env)')
    expect(findMatchingUserDenyRule('Grep', { path: envPath, pattern: 'SECRET' }, cwd, opts)).toBe('Read(./.env)')
    expect(findMatchingUserDenyRule('Grep', { glob: '.env', pattern: 'SECRET' }, cwd, opts)).toBe('Read(./.env)')
    expect(findMatchingUserDenyRule('Glob', { pattern: '.env' }, cwd, opts)).toBe('Read(./.env)')
    expect(findMatchingUserDenyRule('Glob', { path: envPath, pattern: '*' }, cwd, opts)).toBe('Read(./.env)')
    expect(findMatchingUserDenyRule('Grep', { path: path.join(cwd, 'src'), pattern: 'foo' }, cwd, opts)).toBeNull()

    // Edit group: Edit, Write, NotebookEdit
    expect(findMatchingUserDenyRule('Edit', { file_path: cfgPath }, cwd, opts)).toBe('Edit(config/**)')
    expect(findMatchingUserDenyRule('Write', { file_path: cfgPath }, cwd, opts)).toBe('Edit(config/**)')
    expect(findMatchingUserDenyRule('NotebookEdit', { notebook_path: path.join(cwd, 'config', 'nb.ipynb') }, cwd, opts)).toBe(
      'Edit(config/**)',
    )
    expect(findMatchingUserDenyRule('Write', { file_path: path.join(cwd, 'src', 'app.ts') }, cwd, opts)).toBeNull()
  })

  it('blocks compound Bash and PowerShell bypasses (&&, ||, ;, |, newline, subshell, substitution)', () => {
    const home = makeTempDir()
    const cwd = makeTempDir()
    writeSettings(home, 'settings.json', ['Bash(rm:*)', 'PowerShell(Remove-Item:*)'])
    const opts = { homeDir: home }

    const bashBypasses = [
      'echo x && rm -rf y',
      'false || rm -rf y',
      'a; rm -rf y',
      'echo a | rm -rf y',
      'echo a\nrm -rf y',
      'echo $(rm -rf y)',
      'echo `rm -rf y`',
      '(rm -rf y)',
      'FOO=1 rm -rf y',
    ]
    for (const command of bashBypasses) {
      expect(findMatchingUserDenyRule('Bash', { command }, cwd, opts), command).toBe('Bash(rm:*)')
    }
    expect(findMatchingUserDenyRule('Bash', { command: 'echo "rm -rf y"' }, cwd, opts)).toBeNull()
    expect(findMatchingUserDenyRule('Bash', { command: "echo 'a; rm -rf y'" }, cwd, opts)).toBeNull()

    const psBypasses = [
      'Write-Host ok; remove-item -Recurse -Force ./tmp',
      'Write-Host ok && Remove-Item ./tmp',
      'Get-Item a | Remove-Item',
      'Write-Host ok\nRemove-Item ./tmp',
      'Write-Host $(Remove-Item ./tmp)',
    ]
    for (const command of psBypasses) {
      expect(findMatchingUserDenyRule('PowerShell', { command }, cwd, opts), command).toBe('PowerShell(Remove-Item:*)')
    }
    expect(findMatchingUserDenyRule('PowerShell', { command: "Write-Host 'Remove-Item ./tmp'" }, cwd, opts)).toBeNull()
  })
})
