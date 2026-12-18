import { expect, it } from 'vitest'
import { chat, success, upload } from './session-antigravity-fixture.test-support'

it.each(['completion veto', 'completion confirmation', 'creation veto'] as const)(
  'checks %s against the confirmed client task list',
  async (scenario) => {
    await upload('tok-a', 'user', {
      settings: JSON.stringify({
        hooks: {
          TaskCreated: [{ hooks: [{ type: 'command', command: 'new-task' }] }],
          TaskCompleted: [{ hooks: [{ type: 'command', command: 'task-audit' }] }],
        },
      }),
    })
    const own = await chat('/work/tasks')
    try {
      const { sendMcpCall } = await import('./session-mcp-call')
      const { client, session } = own
      session.host = {
        tools: ['TodoWrite'],
        platform: 'linux',
        place: 'fixture',
        taskCompletionProtocol: 1,
        taskCreationProtocol: 1,
      }
      const a = { taskId: 'a', content: 'Inspect', status: 'pending' }
      const b = { taskId: 'b', content: 'Inspect', status: 'completed' }
      const done = { ...a, content: 'Inspect again', status: 'completed' }
      let list = [a, b]
      let writes = 0
      let invalid = false
      let creating = false
      client.mcpResponse = async (frame) => {
        if (creating) {
          expect(frame.taskCreationHook).toBe(true)
          client.send({
            type: 'mcp:todo-check',
            requestId: frame.requestId,
            ids: invalid ? ['b'] : [],
            createdIds: ['b'],
          })
          const reply = await client.next((f) => f.type === 'mcp:todo-result' && f.requestId === frame.requestId)
          if (!reply.allowed) frame.veto = reply.reason
          return
        }
        if (!frame.taskCompletionHook || (!invalid && list[0]?.taskId !== 'a')) return
        client.send({ type: 'mcp:todo-check', requestId: frame.requestId, ids: [invalid ? 'unknown' : 'a'] })
        const reply = await client.next((f) => f.type === 'mcp:todo-result' && f.requestId === frame.requestId)
        if (!reply.allowed) frame.veto = reply.reason
      }
      client.mcpReply = (frame) => {
        if (frame.veto) return { isError: true, content: [{ type: 'text', text: frame.veto }] }
        if (frame.toolName === 'TodoWrite') {
          list = frame.input.todos
          writes++
        }
        return { content: [{ type: 'text', text: JSON.stringify(list) }] }
      }
      client.hookResponse = () => ({ ...success(), exitCode: 2, stderr: 'private' })
      const write = () => sendMcpCall(session, 'TodoWrite', { todos: [b, done] })
      const hooks = () => client.hookCalls.filter((f) => f.event === 'TaskCompleted')
      if (scenario === 'completion veto') {
        const blocked = await write()
        expect(blocked).toMatchObject({ isError: true })
        expect(JSON.stringify(blocked)).not.toContain('private')
        expect(writes).toBe(0)
        expect(hooks()).toHaveLength(1)
        expect(hooks()[0]).toMatchObject({
          command: 'task-audit',
          codexToolHook: { source: 'user' },
          payload: { task_id: 'a', task_subject: 'Inspect again', task_status: 'completed' },
        })
      }
      if (scenario === 'completion confirmation') {
        client.hookResponse = () => success()
        await write()
        await write()
        expect(hooks()).toHaveLength(1)
        expect(writes).toBe(2)
        invalid = true
        expect(await write()).toMatchObject({ isError: true })
        expect(writes).toBe(2)
        expect(client.mcpCalls.every((f) => f.toolName === 'TodoWrite')).toBe(true)
        expect(hooks()).toHaveLength(1)
      }
      if (scenario === 'creation veto') {
        invalid = true
        creating = true
        list = [done]
        const creations = () => client.hookCalls.filter((f) => f.event === 'TaskCreated')
        expect(await write()).toMatchObject({ isError: true })
        expect(creations()).toHaveLength(0)
        invalid = false
        client.hookResponse = () => ({ ...success(), exitCode: 2 })
        expect(await write()).toMatchObject({ isError: true })
        expect(list).toEqual([done])
        expect(creations()[0]).toMatchObject({
          command: 'new-task',
          payload: { task_id: 'b', task_subject: 'Inspect' },
        })
        expect(hooks()).toHaveLength(0)
      }
    } finally {
      own.close()
    }
  },
  45000,
)
