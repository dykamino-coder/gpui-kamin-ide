import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const result = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='

export function codexImage(notify, threadId, turnId) {
  const item = { id: randomUUID(), type: 'imageGeneration' }
  notify('item/started', { threadId, turnId, item })
  const completed = { ...item, status: 'completed', result }
  notify('rawResponseItem/completed', { threadId, turnId, item: { ...completed, type: 'image_generation_call' } })
  notify('item/completed', { threadId, turnId, item: completed })
}

export async function antigravityImage(hook, respond, step, state, stepIdx) {
  const name = 'generate_image'
  const args = { Prompt: 'A hill', ImageName: 'hill' }
  const toolCall = { id: 'picture', name, args }
  const permission = await hook('PreToolUse', { toolCall, stepIdx })
  if (permission.decision !== 'auto_approve') throw new Error('Image generation denied')
  respond({ tool_calls: [{ name, args }] })
  const deadline = Date.now() + 10000
  while (!fs.existsSync(state('image-started'))) {
    if (Date.now() >= deadline) throw new Error('Missing image progress acknowledgement')
    await sleep(25)
  }
  step('GENERATE_IMAGE', 'MODEL', { media: [{ uri: 'data:image/png;base64,' + result, mime_type: 'image/png' }] })
}
