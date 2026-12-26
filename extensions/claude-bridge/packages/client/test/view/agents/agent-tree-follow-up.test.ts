import { beforeEach, describe, expect, it } from 'vitest'
import { createAgentTree, findAgentByName, readAgentRecords } from '../../../chat-view.js'
import { ChatAgents } from './chat-agents.js'
const stamp = (s: number) => new Date(1700000000000 + s * 1000).toISOString()
const use = (id: string, name: string, input: object, s: number) => ({type:'assistant', timestamp:stamp(s), message:{content:[{type:'tool_use', id, name, input}]}})
const result = (id: string, s: number, is_error = false, content = 'Message sent successfully') => ({type:'user', timestamp:stamp(s), message:{content:[{type:'tool_result', tool_use_id:id, content, is_error}]}})
const idle = (emitted: number, received = emitted) => ({type:'user', timestamp:stamp(received), message:{content:`<teammate-message teammate_id="worker">${JSON.stringify({type:'idle_notification', timestamp:stamp(emitted)})}</teammate-message>`}})
const report = (s: number) => ({type:'user', timestamp:stamp(s), message:{content:'<teammate-message teammate_id="worker">Synthetic follow-up report</teammate-message>'}})
const spawn = (team?: string) => [use('spawn', 'Agent', {name:'worker', team_name:team}, 1), result('spawn', 2, false, 'Spawned successfully.\nagent_id: worker@synthetic\nname: worker\nThe agent is now running and will receive instructions via mailbox.')]
const follow = (id = 'follow', s = 10) => [use(id, 'SendMessage', {recipient:'worker', type:'message', content:'Synthetic follow-up'}, s), result(id, s + 1)]
let chat = new ChatAgents()
const agent = (of = chat) => of.find('worker')
beforeEach(() => {chat = new ChatAgents()})
describe('persistent teammate follow-up (INC-2026-0056)', () => {
 for (const team of [undefined, 'synthetic-team']) {
  it(`represents spawn → idle → acknowledged follow-up → report → idle (${team ?? 'standalone'})`, () => {
   chat.read(spawn(team)); expect(agent()?.status).toBe('running')
   chat.read([idle(3)]); expect(agent()?.status).toBe('done')
   chat.read(follow()); expect(agent()?.status).toBe('running')
   chat.read([report(12)]); expect(agent()?.status).toBe('running')
   chat.read([idle(13)]); expect(agent()?.status).toBe('done')
  })
  it(`reactivates the original row after cleanup/replay completion (${team ?? 'standalone'})`, () => {
   chat.read([...spawn(team), idle(3)]); const original = agent()
   chat.settle()
   expect(agent()).toBeUndefined(); chat.read(follow())
   expect(agent()).toBe(original); expect(agent()?.status).toBe('running')
   expect(chat.panel().active.count).toBe(1)
  })
 }
 it('ignores an earlier emitted idle received after an acknowledged follow-up', () => {
  chat.read([...spawn('team'), idle(3), ...follow(), idle(5, 20)])
  expect(agent()?.status).toBe('running')
  chat.read([idle(21)]); expect(agent()?.status).toBe('done')
 })
 it('does not reopen on an unacknowledged/failed send or after shutdown', () => {
  chat.read([...spawn('team'), idle(3), follow()[0]])
  expect(agent()?.status).toBe('done'); chat.read([result('follow', 11, true)]); expect(agent()?.status).toBe('done')
  chat.read([use('stop', 'SendMessage', {recipient:'worker', type:'shutdown_request', content:'shutdown_request'}, 12), ...follow('later', 13)])
  expect(agent()?.status).toBe('terminated')
 })
 it('keeps same-name teammates in different parent tabs separate', () => {
  const other = new ChatAgents()
  chat.read([...spawn('team'), idle(3)]); other.read([...spawn('team'), idle(3)])
  chat.read(follow()); expect(agent()?.status).toBe('running'); expect(agent(other)?.status).toBe('done')
 })
 it('reconnect replay and duplicate follow-up acknowledgements preserve the newest idle', () => {
  const entries = [...spawn('team'), idle(3), ...follow(), report(12), idle(13)]
  const tree = createAgentTree(); readAgentRecords(tree, entries); readAgentRecords(tree, follow())
  expect(findAgentByName(tree, 'worker')?.status).toBe('done')
  // Replay staging can receive newer transcript chunks before earlier ones.
  const staged = createAgentTree(); readAgentRecords(staged, entries.slice(3)); readAgentRecords(staged, entries.slice(0, 3))
  expect(findAgentByName(staged, 'worker')?.status).toBe('done')
 })
 it('handles an acknowledgement delivered before its tool call without reopening newer idle', () => {
  chat.read([...spawn('team'), idle(3), result('follow', 11)])
  expect(agent()?.status).toBe('done'); chat.read([follow()[0]])
  expect(agent()?.status).toBe('running'); chat.read([idle(13), result('follow', 11)])
  expect(agent()?.status).toBe('done')
 })
 it('bounds unresolved call metadata and retains the newest follow-up', () => {
  chat.read([...spawn('team'), idle(3), follow('old')[0]])
  chat.read(Array.from({length: 300}, (_, i) => result(`unrelated-${i}`, 12)))
  chat.read([result('old', 11)]); expect(agent()?.status).toBe('done')
  chat.read(follow('new', 20)); expect(agent()?.status).toBe('running')
 })

})
