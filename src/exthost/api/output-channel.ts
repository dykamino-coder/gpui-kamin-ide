// `vscode.window.createOutputChannel`: a (Log)OutputChannel whose text lives in
// the renderer Logs panel. This process keeps no copy, so an open channel does
// not hold the whole log in Node.
import { noopEvent } from "./shared.js"

export type OutputOp = "append" | "replace" | "clear" | "dispose" | "show"
export type EmitOutputEvent = (event: { channel: string; op: OutputOp; text?: string; extensionId: string }) => void

/** `vscode.LogLevel`; Info is a LogOutputChannel's default level. */
const LogLevel = { Trace: 1, Debug: 2, Info: 3, Warning: 4, Error: 5 } as const

function renderPart(part: unknown): string {
  if (part instanceof Error) return part.stack ?? part.message
  return typeof part === "string" ? part : JSON.stringify(part)
}

export function createOutputChannel(emitOutputEvent: EmitOutputEvent, extId: string, name: string) {
  let disposed = false
  const emit = (op: OutputOp, text?: string): void => {
    if (disposed) return
    emitOutputEvent(text === undefined
      ? { channel: name, op, extensionId: extId }
      : { channel: name, op, text, extensionId: extId })
  }
  const logLevel: number = LogLevel.Info
  const log = (level: number, label: string, message: unknown, args: unknown[]): void => {
    if (level < logLevel) return
    const text = [message, ...args].map(renderPart).join(" ")
    emit("append", `${new Date().toISOString()} [${label}] ${text}\n`)
  }
  return {
    name,
    append(v: string) { emit("append", v) },
    appendLine(v: string) { emit("append", `${v}\n`) },
    replace(v: string) { emit("replace", v) },
    clear() { emit("clear") },
    show() { emit("show") },
    hide() { /* the Logs panel owns its visibility */ },
    dispose() { emit("dispose"); disposed = true },
    trace(message: unknown, ...args: unknown[]) { log(LogLevel.Trace, "trace", message, args) },
    debug(message: unknown, ...args: unknown[]) { log(LogLevel.Debug, "debug", message, args) },
    info(message: unknown, ...args: unknown[]) { log(LogLevel.Info, "info", message, args) },
    warn(message: unknown, ...args: unknown[]) { log(LogLevel.Warning, "warning", message, args) },
    error(message: unknown, ...args: unknown[]) { log(LogLevel.Error, "error", message, args) },
    logLevel, onDidChangeLogLevel: noopEvent,
  }
}
