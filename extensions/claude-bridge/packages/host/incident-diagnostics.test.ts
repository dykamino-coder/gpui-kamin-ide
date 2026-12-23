import { afterEach, describe, expect, it, vi } from "vitest"

import { formatIncidentLine, normalizeConnectionTransition, normalizeRendererSample } from "./incident-diagnostics"

describe("incident diagnostics", () => {
  it("records only allowlisted connection fields", () => {
    const secretTab = "tab-token-prompt-secret"
    const record = normalizeConnectionTransition(secretTab, {
      status: "error",
      error: "401 token=secret prompt=private",
      retryAttempt: 4.9,
      payload: "must-not-survive",
    })
    const line = formatIncidentLine(record)

    expect(record).toMatchObject({ status: "error", cause: "auth", retryAttempt: 4 })
    expect(record.tabRef).toMatch(/^[a-f0-9]{12}$/)
    expect(line).not.toContain(secretTab)
    expect(line).not.toContain("token=secret")
    expect(line).not.toContain("prompt=private")
    expect(line).not.toContain("must-not-survive")
  })

  it("bounds renderer counters and rejects arbitrary fields", () => {
    const record = normalizeRendererSample({
      role: "chat",
      heapMB: Number.POSITIVE_INFINITY,
      retainedTabs: -3,
      retainedEntries: 9e20,
      activeEntries: 12.8,
      storeWindow: 4_000,
      scrollUpMax: 16_000,
      windowState: "over-configured-window",
      transcript: "private chat content",
    })
    const text = JSON.stringify(record)

    expect(record).toMatchObject({
      role: "chat",
      heapMB: null,
      retainedTabs: 0,
      retainedEntries: 1_000_000_000,
      activeEntries: 12,
      windowState: "over-configured-window",
    })
    expect(text).not.toContain("transcript")
    expect(text).not.toContain("private chat content")
  })

  it("maps malformed values to safe defaults", () => {
    expect(normalizeConnectionTransition(null, null)).toMatchObject({
      status: "error",
      cause: "unknown",
      retryAttempt: 0,
    })
    expect(normalizeRendererSample(null)).toMatchObject({
      role: "unknown",
      windowState: "unknown",
      heapMB: null,
    })
  })

  it("keeps the scroll counters as plain counts", () => {
    const raw = { role: "chat", scroll: { steps: 9.7, easedSteps: 2, writes: 12, upJumps: -1, maxLagMs: "x", tab: "secret-tab" } }
    expect(normalizeRendererSample(raw).scroll).toEqual({ steps: 9, easedSteps: 2, writes: 12, upJumps: 0, maxLagMs: 0 })
    expect(normalizeRendererSample({ role: "chat" })).not.toHaveProperty("scroll")
  })

  it("classifies abnormal WebSocket closes without persisting the reason", () => {
    const record = normalizeConnectionTransition("tab", {
      status: "disconnected",
      closeCode: 1006,
      error: "private close reason",
    })

    expect(record.cause).toBe("network")
    expect(JSON.stringify(record)).not.toContain("private close reason")
  })

  describe("agent retention counters (INC-2026-0008 debug gate)", () => {
    afterEach(() => { vi.unstubAllEnvs() })
    const raw = { role: "tools", agentRetention: { slots: 3, storedEntries: 1800.7, uuidIndex: -1, closedTabSlots: "x", tab: "secret-tab" } }

    it("are absent without the debug acceptance switch", () => {
      vi.stubEnv("KAMIN_DEBUG_AGENT_RETENTION", "")
      expect(normalizeRendererSample(raw)).not.toHaveProperty("agentRetention")
      vi.stubEnv("KAMIN_DEBUG_AGENT_RETENTION", "true")
      expect(normalizeRendererSample(raw)).not.toHaveProperty("agentRetention")
    })

    it("are bounded counts only when KAMIN_DEBUG_AGENT_RETENTION=1", () => {
      vi.stubEnv("KAMIN_DEBUG_AGENT_RETENTION", "1")
      const record = normalizeRendererSample(raw)
      expect(record.agentRetention).toEqual({ slots: 3, storedEntries: 1800, uuidIndex: 0, closedTabSlots: 0 })
      expect(formatIncidentLine(record)).not.toContain("secret-tab")
    })
  })
})
