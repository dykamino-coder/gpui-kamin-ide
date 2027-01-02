//! Сравниваем наблюдаемые события расширений с доставкой целых снимков.
import { expect, it, vi } from "vitest"
import type { SessionsSnapshot } from "../../api/types.js"
import { SessionsApi } from "../../exthost/api/sessions.js"
import { testDirectories } from "../test-directories.js"
import { applyFrame, type SessionFrame } from "./session-frame.js"
import * as service from "./sessions.js"

const tmp = testDirectories()
function observer(initial: SessionsSnapshot) {
  const calls: unknown[] = []
  let publish = (_s: SessionsSnapshot) => { /* до подписки */ }
  const api = new SessionsApi({
    list: () => initial,
    getActive: service.getActiveSession,
    onChange(fn) { publish = fn; return { dispose: vi.fn() } },
    onActiveChange: service.onActiveSessionChange,
    createSession: vi.fn(), deleteSession: vi.fn(), updateSession: vi.fn(), setActiveSession: vi.fn(),
  })
  api.onDidChangeSessions(event => calls.push([event, api.active?.id, api.all.map(s => s.id)]))
  api.onDidChangeActiveSession(active => calls.push([active, api.active?.id]))
  api.onDidChangeProjects(projects => calls.push(projects))
  return { calls, publish, api }
}

it("delivers a single record per edit with the same order, getters and events", () => {
  const dir = tmp()
  vi.stubEnv("APPDATA", dir)
  service.initSessions(dir, vi.fn())
  const a = service.newSession()
  const b = service.newSession()
  const initial = service.listSessions()
  const whole = observer(initial)
  const changes = observer(initial)
  let current: SessionsSnapshot | null = initial
  const frames: SessionFrame[] = []
  const subscription = service.onSessionsChange((next, frame) => {
    expect(frame).toHaveProperty("delta")
    frames.push(frame)
    current = applyFrame(current, structuredClone(frame))
    expect(current).toEqual(next)
    whole.publish(next)
    if (current) changes.publish(current)
  })
  try {
    service.setActiveSession(a.id, "active-only", "again", 1)
    service.setSessionPinned(a.id, true)
    service.renameSession(a.id, "New")
    service.setSessionColor(a.id, "red")
    service.setSessionColor(a.id, null)
    service.setSessionState(a.id, { webUrl: "https://example.com" })
    service.updateSession(a.id, { metadata: { extra: 1 } })
    service.moveSessionBefore(b.id, a.id)
    service.deactivateSession(a.id)
    service.setActiveSession(a.id, "active-only", "open", 2)
    service.newSessionInFolder("another")
    service.deleteSession(b.id)
    service.setActiveSession(null)
    expect(frames).toHaveLength(13)
    expect(changes.calls).toEqual(whole.calls)
    expect(initial.sessions[0]?.name).toBe(a.name)
    const skipped = frames[2]
    if (!skipped) throw new Error("Missing rename")
    expect(applyFrame(initial, skipped)).toBeNull()
    expect(applyFrame(null, skipped)).toBeNull()
    expect(applyFrame(null, service.listSessions())).toEqual(current)
  } finally {
    subscription.dispose()
    changes.api.dispose()
    whole.api.dispose()
    vi.unstubAllEnvs()
  }
})
