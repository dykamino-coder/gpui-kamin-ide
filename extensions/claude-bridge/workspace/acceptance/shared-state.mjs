import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { check } from './report.mjs'
import { poll } from './resources.mjs'
import { ready, selectKnownTab } from './browser.mjs'

const invoke = (page, name, ...args) =>
  page.evaluate(([name, args]) => window.kaminBridge.invoke(name, ...args), [name, args])

// Subscribe before navigation. Keep only revisions on the second page, never
// transcript contents, attachment data, session IDs or raw network traces.
export async function openPeer(page, origin, tab) {
  const events = { draft: [], shell: [] }
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    let frame
    try { frame = JSON.parse(payload.toString()) } catch { return }
    if (frame?.kind !== 'event') return
    if (frame.channel === 'workspace:draft:state' && frame.args[0] === tab)
      events.draft.push(frame.args[1].revision)
    if (frame.channel === 'workspace:shell:state') events.shell.push(frame.args[0].revision)
  }))
  await ready(page, origin)
  await selectKnownTab(page, tab)
  return events
}

async function published(events, start, end, code) {
  await poll(() => events.includes(end), { code })
  const revisions = events.filter(n => n > start)
  check(revisions.length === end - start && revisions.every((n, i) => n === start + i + 1), code)
}

export async function verifyCatalog(owned, first, second) {
  const name = 'review-' + randomUUID()
  const content = 'Проверь изменения ' + randomUUID()
  const file = '/workspace/.claude/skills/' + name + '/SKILL.md'
  const agent = '/workspace/.claude/agents/' + name + '.md'
  await owned.exec("require('fs').mkdirSync('/workspace/.claude/agents', { recursive: true })")
  await owned.write(agent, '---\nmodel: sonnet\ntools: Read, Grep\n---\n' + content)
  const agents = await second.evaluate(() => window.kaminBridge.listAgents())
  const entry = agents.find(a => a.path === agent && a.name === name && a.source === 'project')
  check(entry?.model === 'sonnet' && isDeepStrictEqual(entry.tools, ['Read', 'Grep']), 'PROJECT_AGENT')
  const listed = page => page.evaluate(async file =>
    (await window.kaminBridge.listSkills()).find(s => s.path === file), file)
  check(!await listed(second), 'SKILL_PREEXISTING')
  const created = await first.evaluate(([name, content]) =>
    window.kaminBridge.createSkill(name, content), [name, content])
  check(created.path === file, 'SKILL_PATH')
  const skill = await listed(second)
  check(skill?.name === name && skill.canDelete, 'SKILL_CREATED')
  const read = page => page.evaluate(file => window.kaminBridge.readSkill(file), file)
  const body = await read(second)
  check(body?.startsWith('---\nname: ' + name + '\n') && body.endsWith(content) &&
    body === await owned.read(file), 'SKILL_CONTENT')
  await second.evaluate(file => window.kaminBridge.deleteSkill(file), file)
  check(!await listed(first) && await read(first) === null, 'SKILL_DELETED')
  await owned.exec(`if (require('fs').existsSync(${JSON.stringify(file)})) process.exitCode = 1`)
}

async function verifyDraft(first, second, tab, events) {
  const get = page => invoke(page, 'workspace:draft:get', tab)
  const put = (page, revision, text) => invoke(page, 'workspace:draft:update', tab, revision, { text })
  for (const page of [first, second]) await page.locator('[data-workspace-draft="saved"]').waitFor()
  const original = await get(first)
  check(isDeepStrictEqual(original, await get(second)), 'DRAFT_INITIAL')
  const text = 'Черновик ' + randomUUID()
  const saved = await put(first, original.revision, text)
  check(saved.accepted && saved.state.revision === original.revision + 1 && saved.state.value.text === text,
    'DRAFT_COMMIT')
  const conflict = await put(second, original.revision, 'stale')
  check(conflict.accepted === false && conflict.state.revision === saved.state.revision &&
    conflict.state.value.text === text, 'DRAFT_CONFLICT')
  const verify = async (revision, value) => {
    for (const page of [first, second]) {
      const state = await get(page)
      check(state.revision === revision && isDeepStrictEqual(state.value, value), 'DRAFT_READBACK')
      await poll(async () => await page.locator('#prompt-input').inputValue() === value.text, { code: 'DRAFT_INPUT' })
    }
  }
  await verify(saved.state.revision, { ...original.value, text })
  const restored = await put(second, saved.state.revision, original.value.text)
  check(restored.accepted && restored.state.revision === saved.state.revision + 1, 'DRAFT_RESTORE')
  await verify(restored.state.revision, original.value)
  await published(events, original.revision, restored.state.revision, 'DRAFT_EVENTS')
}

export async function verifySharedState(first, second, tab, events) {
  await verifyDraft(first, second, tab, events.draft)
  const read = page => invoke(page, 'workspace:shell:get')
  const resize = (page, patch) => invoke(page, 'workspace:shell:update', { type: 'resize', ...patch })
  const start = await read(first)
  const sidebarWidth = start.sidebarWidth === 331 ? 332 : 331
  const rightWidth = start.rightWidth === 371 ? 372 : 371
  const replies = await Promise.all([resize(first, { sidebarWidth }), resize(second, { rightWidth })])
  const [early, latest] = replies.sort((a, b) => a.revision - b.revision)
  check(early.revision === start.revision + 1 && latest.revision === start.revision + 2 &&
    latest.sidebarWidth === sidebarWidth && latest.rightWidth === rightWidth, 'SHELL_CONCURRENT')
  const refused = await resize(second, { sidebarWidth: 1 }).then(() => false,
    error => error.message.includes('layout could not be saved'))
  check(refused, 'SHELL_VALIDATION')
  for (const page of [first, second]) check(isDeepStrictEqual(await read(page), latest), 'SHELL_READBACK')
  await published(events.shell, start.revision, latest.revision, 'SHELL_EVENTS')
}
