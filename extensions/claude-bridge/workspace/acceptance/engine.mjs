import { check } from './report.mjs'

export function selection(engine, model, mode) {
  if (engine === undefined && model === undefined) return undefined
  check(mode !== 'fixture', 'ENGINE_LIVE_ONLY')
  check(['claude', 'codex', 'antigravity'].includes(engine), 'ENGINE_INVALID')
  check(typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(model), 'MODEL_INVALID')
  return { engine, model }
}

export const requested = selection(process.env.BRIDGEWEB_ACC_ENGINE, process.env.BRIDGEWEB_ACC_MODEL)

export function switchSelection(primary, engine, model, mode = 'live') {
  const target = selection(engine, model, mode)
  if (target) {
    check(mode === 'live', 'SWITCH_LIVE_ONLY')
    check(primary && target.engine !== primary.engine, 'SWITCH_PRIMARY_INVALID')
  }
  return target
}

export const switchTarget = switchSelection(requested,
  process.env.BRIDGEWEB_ACC_SWITCH_ENGINE, process.env.BRIDGEWEB_ACC_SWITCH_MODEL)

export function verifyReply(snapshot, target = requested) {
  if (!target) return
  // Native Claude transcripts omit engine. Projected engines always mark it.
  const engine = snapshot.engine === undefined ? 'claude' : snapshot.engine
  check(engine === target.engine, 'REPLY_ENGINE_MISMATCH')
  // Claude accepts aliases such as opus and records a versioned model ID.
  if (snapshot.model === target.model) return
  const family = engine === 'claude' && typeof snapshot.model === 'string'
    ? /^claude-(opus|sonnet|haiku|fable)(?:-\d+)+$/.exec(snapshot.model)?.[1]
    : undefined
  check(family && family === target.model, 'REPLY_MODEL_MISMATCH')
}
