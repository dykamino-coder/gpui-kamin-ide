import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { replaceSkillsOverlay } from './skills-snapshot'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-skills-snapshot-'))
  tempDirs.push(dir)
  return dir
}

function write(root: string, relativePath: string, content: string): void {
  const target = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf-8')
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('replaceSkillsOverlay', () => {
  it('gives commands the extension Claude Code reads, and leaves the files of a skill as they are', () => {
    const root = tempDir()
    const source = path.join(root, 'user')
    write(source, 'team/upper.MD', 'upper')
    write(source, 'notes.txt', 'text')
    replaceSkillsOverlay(path.join(root, 'commands'), source, null, undefined, undefined, true)
    expect(fs.readdirSync(path.join(root, 'commands/team'))).toEqual(['upper.md'])
    expect(fs.readdirSync(path.join(root, 'commands')).sort()).toEqual(['notes.txt', 'team'])
    replaceSkillsOverlay(path.join(root, 'skills'), source)
    expect(fs.readdirSync(path.join(root, 'skills/team'))).toEqual(['upper.MD'])
  })

  it('stages skills inside a session whose temporary path exceeds 260 characters', () => {
    const root = tempDir()
    const source = path.join(root, 'user')
    const session = path.join(root, ...Array(8).fill('project-with-a-long-workspace-name'))
    write(source, 'docs/SKILL.md', 'instructions')
    replaceSkillsOverlay(path.join(session, 'skills'), source)
    expect(fs.readFileSync(path.join(session, 'skills/docs/SKILL.md'), 'utf8')).toBe('instructions')
    expect(fs.readdirSync(session)).toEqual(['skills'])
  })

  it('copies large resources without loading their contents and preserves executable permissions', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    const destination = path.join(root, 'session', 'skills')
    write(user, 'large/run', 'resource')
    const resource = path.join(user, 'large/run')
    fs.truncateSync(resource, 64 * 1024 * 1024)
    fs.chmodSync(resource, 0o755)
    const read = vi.spyOn(fs, 'readFileSync')
    try {
      replaceSkillsOverlay(destination, user)
      expect(read).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
    }
    const copied = fs.statSync(path.join(destination, 'large/run'))
    expect(copied.size).toBe(64 * 1024 * 1024)
    if (process.platform !== 'win32') expect(copied.mode & 0o777).toBe(0o755)
  })
  it('creates each destination directory only once for a tree of sibling resources', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    for (let i = 0; i < 12; i++) write(user, 'shared/' + i, String(i))
    const create = vi.spyOn(fs, 'mkdirSync')
    try {
      replaceSkillsOverlay(path.join(root, 'session', 'skills'), user)
      expect(create.mock.calls.filter(([dir]) => path.basename(String(dir)) === 'shared')).toHaveLength(1)
    } finally {
      create.mockRestore()
    }
  })

  it('uses user skills as the base and project skills as the override', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    const project = path.join(root, 'project')
    const destination = path.join(root, 'session', '.claude', 'skills')
    write(user, 'shared/SKILL.md', 'user')
    write(user, 'user-only/SKILL.md', 'user-only')
    write(project, 'shared/SKILL.md', 'project')
    write(project, 'project-only/SKILL.md', 'project-only')

    replaceSkillsOverlay(destination, user, project)

    expect(fs.readFileSync(path.join(destination, 'shared/SKILL.md'), 'utf-8')).toBe('project')
    expect(fs.readFileSync(path.join(destination, 'user-only/SKILL.md'), 'utf-8')).toBe('user-only')
    expect(fs.readFileSync(path.join(destination, 'project-only/SKILL.md'), 'utf-8')).toBe('project-only')
  })

  it('keeps the last generation on I/O failure and never exposes a rejected project override', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    const project = path.join(root, 'project')
    const destination = path.join(root, 'session', 'skills')
    write(destination, 'active/SKILL.md', 'live')
    write(user, 'shared/SKILL.md', 'user')
    write(project, 'shared/SKILL.md', 'project')
    const reject = vi.fn()
    const disk = Object.assign(new Error('disk'), { syscall: 'read' })
    expect(() =>
      replaceSkillsOverlay(destination, user, project, reject, () => {
        throw disk
      }),
    ).toThrow('disk')
    expect(reject).not.toHaveBeenCalled()
    expect(fs.readFileSync(path.join(destination, 'active/SKILL.md'), 'utf8')).toBe('live')
    expect(fs.readdirSync(path.dirname(destination))).toEqual(['skills'])
    replaceSkillsOverlay(destination, user, project, reject, (source) => {
      if (source.startsWith(project)) throw new Error('invalid')
      return 'user'
    })
    expect(reject).toHaveBeenCalledOnce()
    expect(fs.existsSync(path.join(destination, 'shared/SKILL.md'))).toBe(false)
  })

  it('removes stale files when a complete snapshot deletes a skill', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    const destination = path.join(root, 'session', '.claude', 'skills')
    write(user, 'removed/SKILL.md', 'old')
    replaceSkillsOverlay(destination, user)
    fs.rmSync(path.join(user, 'removed'), { recursive: true, force: true })

    replaceSkillsOverlay(destination, user)

    expect(fs.existsSync(path.join(destination, 'removed/SKILL.md'))).toBe(false)
  })

  it('lets a project directory replace a colliding user file', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    const project = path.join(root, 'project')
    const destination = path.join(root, 'session', '.claude', 'skills')
    write(user, 'collision', 'user-file')
    write(project, 'collision/SKILL.md', 'project-directory')

    replaceSkillsOverlay(destination, user, project)

    expect(fs.statSync(path.join(destination, 'collision')).isDirectory()).toBe(true)
    expect(fs.readFileSync(path.join(destination, 'collision/SKILL.md'), 'utf-8')).toBe('project-directory')
  })

  it('replaces a legacy user symlink without writing project skills through it', () => {
    const root = tempDir()
    const user = path.join(root, 'user')
    const project = path.join(root, 'project')
    const destination = path.join(root, 'session', '.claude', 'skills')
    write(user, 'user-only/SKILL.md', 'user-only')
    write(project, 'project-only/SKILL.md', 'project-only')
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.symlinkSync(user, destination, 'junction')

    replaceSkillsOverlay(destination, user, project)

    expect(fs.lstatSync(destination).isSymbolicLink()).toBe(false)
    expect(fs.existsSync(path.join(destination, 'project-only/SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.join(user, 'project-only/SKILL.md'))).toBe(false)
  })
})
