// An extension's OutputChannel goes to the renderer Logs panel only. Its log
// methods write at the channel's level, and a disposed channel writes nothing.
import { expect, it } from "vitest"
import { buildWindow, type NsHooks } from "./ns-builders.js"
import type { EditorsApi } from "./ns-editor.js"

interface OutputEvent { channel: string; op: string; text?: string; extensionId?: string }

function channel() {
  const events: OutputEvent[] = []
  const hooks = { emitOutputEvent: (event: OutputEvent) => { events.push(event) } } as unknown as NsHooks
  const output = buildWindow(hooks, "audit.ext", {} as EditorsApi).createOutputChannel("Audit") as unknown as {
    append(v: string): void
    trace(v: string): void
    debug(v: string): void
    info(v: string): void
    warn(v: string): void
    error(v: string | Error): void
    dispose(): void
    logLevel: number
  }
  return { output, events, appended: () => events.filter((e) => e.op === "append").map((e) => e.text ?? "") }
}

it("writes warnings and errors at the default Info level and leaves trace and debug out", () => {
  const { output, appended } = channel()
  output.trace("fine detail")
  output.debug("debug detail")
  output.info("started")
  output.warn("slow disk")
  output.error(new Error("write failed"))
  const lines = appended()
  expect(lines).toHaveLength(3)
  expect(lines[0]).toMatch(/\[info\] started\n$/)
  expect(lines[1]).toMatch(/\[warning\] slow disk\n$/)
  expect(lines[2]).toMatch(/\[error\] .*write failed/)
})

it("writes nothing after dispose", () => {
  const { output, events } = channel()
  output.dispose()
  const after = events.length
  output.append("late")
  output.error("late error")
  expect(events).toHaveLength(after)
})
