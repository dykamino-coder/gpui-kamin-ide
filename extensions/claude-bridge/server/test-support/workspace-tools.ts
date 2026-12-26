import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'

type Result = { isError?: boolean; content: Array<{ text: string }> }
export type Call = (id: number, name: string, args: Record<string, unknown>) => Promise<Result>

/** Exercise the real filesystem and per-tab state over the same MCP transport as Grep.
 * Each round uses distinct names to catch responses routed to a previous call. */
export async function verifyWorkspaceTools(project: string, call: Call): Promise<void> {
  const root = path.join(project, 'данные проекта')
  fs.mkdirSync(root)
  let id = 100
  const times = new Map<string, number[]>()
  async function run(name: string, args: Record<string, unknown>): Promise<string> {
    const start = performance.now()
    const result = await call(id++, name, args)
    const elapsed = performance.now() - start
    expect(result.isError, name + ' ' + result.content[0]?.text.slice(0, 160)).not.toBe(true)
    const samples = times.get(name) ?? []
    samples.push(elapsed)
    times.set(name, samples)
    return result.content[0]!.text
  }

  const notebook = path.join(root, 'notes.ipynb')
  fs.writeFileSync(
    notebook,
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [{ id: 'first', cell_type: 'markdown', metadata: {}, source: ['initial'] }],
    }),
  )
  expect((await call(id++, 'Read', { file_path: notebook })).content[0]?.text).toContain('initial')
  for (let i = 0; i < 21; i++) {
    const file = path.join(root, 'test ' + i + '.txt')
    const marker = 'проверка-' + i + '-✓'
    await run('Write', { file_path: file, content: 'before ' + marker })
    expect(await run('Read', { file_path: file })).toContain('before ' + marker)
    await run('Edit', { file_path: file, old_string: 'before', new_string: 'after' })
    expect(fs.readFileSync(file, 'utf8')).toBe('after ' + marker)
    const listing = await run('Glob', { path: root, pattern: '*.txt' })
    expect(listing).toContain(path.basename(file))
    expect(listing.match(/\.txt/g)).toHaveLength(i + 1)
    await run('NotebookEdit', { notebook_path: notebook, cell_id: 'first', new_source: marker, edit_mode: 'replace' })
    expect(JSON.parse(fs.readFileSync(notebook, 'utf8')).cells[0].source).toEqual([marker])
    await run('TodoWrite', { todos: [{ content: marker, status: 'in_progress', activeForm: marker }] })
    expect(await run('TodoList', {})).toContain(marker)
    expect(await run('ShowWidget', { html: '<p>' + marker + '</p>' })).toContain('Widget')
  }
  for (const [name, values] of times) {
    const warm = values.slice(1).sort((a, b) => a - b)
    console.log(
      JSON.stringify({ name, first: values[0], median: (warm[9]! + warm[10]!) / 2, p95: warm[18], max: warm.at(-1) }),
    )
  }
  const reads = await Promise.all(
    Array.from({ length: 12 }, (_, i) => call(id++, 'Read', { file_path: path.join(root, 'test ' + i + '.txt') })),
  )
  reads.forEach((read, i) => expect(read.content[0]?.text).toContain('after проверка-' + i + '-✓'))
  const missing = await call(id++, 'Read', { file_path: path.join(root, 'missing.txt') })
  expect(missing.isError).toBe(true)

  const relative = path.join('данные проекта', 'shared.md')
  await run('Write', { file_path: relative, content: 'first\nsecond' })
  expect(await run('Read', { file_path: relative, offset: 2, limit: 1 })).toBe('2\tsecond')
  await run('Edit', { file_path: relative, old_string: 'second', new_string: 'updated' })
  expect(fs.readFileSync(path.join(project, relative), 'utf8')).toBe('first\nupdated')
  expect(await run('Glob', { path: 'данные проекта', pattern: '*.md', relative_paths: true })).toContain(relative)
  expect(await run('Grep', { path: relative, pattern: 'updated', output_mode: 'content' })).toContain('2:updated')
  for (const [name, args] of [
    ['Grep', { path: relative, pattern: 'first', head_limit: -1 }],
    ['Read', { file_path: relative, byte_limit: 1 }],
  ] as const)
    expect((await call(id++, name, args)).isError).toBe(true)

  // Keep bulk and wide-file operations out of the small-file timing samples.
  const wide = path.join(root, 'wide.log')
  const prefix = Buffer.from('\uFEFFfirst\r\nвторая 😺\r\n', 'utf16le').swap16()
  fs.writeFileSync(wide, prefix)
  fs.truncateSync(wide, 51 * 1024 * 1024)
  expect((await call(id++, 'Read', { file_path: wide })).isError).toBe(true)
  const page = await call(id++, 'Read', { file_path: wide, offset: 2, limit: 1 })
  expect(page.content[0]?.text).toBe('2\tвторая 😺')

  const bulk = path.join(root, 'bulk.log')
  fs.writeFileSync(bulk, '\uFEFF' + 'ж🙂'.repeat(10000))
  const args = { file_path: bulk, limit: 1 }
  expect((await call(id++, 'Read', args)).content[0]?.text).toContain('ж🙂')
  const change = { file_path: bulk, old_string: 'ж', new_string: '$&', replace_all: true }
  expect((await call(id++, 'Edit', change)).isError).not.toBe(true)
  expect(fs.readFileSync(bulk, 'utf8')).toBe('\uFEFF' + '$&🙂'.repeat(10000))
  expect((await call(id++, 'Read', args)).content[0]?.text).toContain('$&🙂')

  // Replace the project policy between calls, preserving both size and mtime.
  const settings = path.join(project, '.claude', 'settings.local.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  for (const index of [0, 1]) {
    const denied = 'test ' + index + '.txt'
    const allowed = 'test ' + (1 - index) + '.txt'
    fs.writeFileSync(settings + '.tmp', JSON.stringify({ permissions: { deny: ['Read(' + denied + ')'] } }))
    fs.utimesSync(settings + '.tmp', 1, 1)
    fs.renameSync(settings + '.tmp', settings)
    const deniedRead = await call(id++, 'Read', { file_path: path.join(root, denied) })
    expect(deniedRead.isError).toBe(true)
    expect(deniedRead.content[0]?.text).toMatch(/denied/i)
    const results = await Promise.all([
      call(id++, 'Glob', { path: root, pattern: '*.txt' }),
      call(id++, 'Grep', { path: root, pattern: 'проверка', output_mode: 'files_with_matches' }),
    ])
    for (const result of results) {
      expect(result.isError).not.toBe(true)
      expect(result.content[0]?.text).toContain(allowed)
      expect(result.content[0]?.text).not.toContain(denied)
    }
  }
}

// No task capability is negotiated by this fixture. These calls exercise
// the client-owned legacy background process and its incremental cursor.
export async function verifyWorkspaceShells(call: Call): Promise<void> {
  let id = 1000
  async function run(name: string, args: Record<string, unknown>) {
    const r = await call(id++, name, args)
    expect(r.isError, name + ' ' + r.content[0]?.text.slice(0, 160)).not.toBe(true)
    return r.content[0]!.text
  }
  const pause = "node -e 'console.log(process.pid); setTimeout(function(){},12000)'"
  for (const [tool, echo] of [
    ['Bash', 'echo'],
    ['PowerShell', 'Write-Output'],
  ] as const) {
    const marker = 'bridge_' + tool
    const first = performance.now()
    expect(await run(tool, { command: echo + ' ' + marker })).toContain(marker)
    const elapsed = performance.now() - first
    const started = await run(tool, { command: echo + ' ' + marker + '; ' + pause, run_in_background: true })
    const bash_id = started.match(/bash_id: (\d+)/)?.[1]
    expect(bash_id).toBeDefined()
    let pid = 0
    let stopped: Result
    try {
      let output = ''
      await expect
        .poll(
          async () => {
            output += await run('BashOutput', { bash_id })
            return output
          },
          { timeout: 5000 },
        )
        .toMatch(/\n\d+\r?\n/)
      expect(output).toContain(marker)
      pid = Number(output.match(/\n(\d+)\r?\n/)![1])
      expect(pid).toBeGreaterThan(0)
      expect(process.kill(pid, 0)).toBe(true)
      const second = await run('BashOutput', { bash_id })
      expect(second).not.toContain(marker)
      expect(second).toContain('running')
    } finally {
      stopped = await call(id++, 'KillShell', { bash_id })
    }
    expect(stopped.content[0]?.text).toContain('Killed background shell')
    expect(await run('BashOutput', { bash_id })).toContain('exited (stopped by request')
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0)
            return false
          } catch (error) {
            return (error as NodeJS.ErrnoException).code === 'ESRCH'
          }
        },
        { timeout: 3000 },
      )
      .toBe(true)
    console.log(JSON.stringify({ tool, first: elapsed, backgroundMs: performance.now() - first - elapsed }))
  }
}
