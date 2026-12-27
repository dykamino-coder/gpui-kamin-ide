//! Validate the sequential filesystem view before running any destructive steps.
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { URI } from "vscode-uri"
import type { HostFs } from "../host-services.js"
import type { WorkspaceFileOp } from "./classes-core.js"

export function needsConfirmation(item: unknown): boolean {
  return (item as { metadata?: { needsConfirmation?: boolean } } | null)?.metadata?.needsConfirmation === true
}

export function pathOf(value: unknown): string {
  const uri = value instanceof URI ? value : URI.parse(String(value), true)
  if (uri.scheme !== "file" || !isAbsolute(uri.fsPath)) throw new Error("Expected an absolute file URI")
  return resolve(uri.fsPath)
}

async function exists(fs: HostFs, path: string): Promise<boolean> {
  try { await fs.stat(path); return true }
  catch (err) {
    // Older fork RPCs carry only the Node error message.
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err instanceof Error && err.message.startsWith("ENOENT:"))) return false
    throw err
  }
}

interface Step { op: WorkspaceFileOp; path: string; from?: string | undefined }

function within(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)
}

// Walk backwards through earlier renames, including renamed parent folders.
// A delete hides its descendants and a create introduces exactly one file.
async function planned(fs: HostFs, steps: Step[], path: string): Promise<boolean> {
  for (const step of steps.toReversed()) {
    if (within(step.path, path)) {
      if (!step.from) return step.op.type === "create" && !relative(step.path, path)
      path = join(step.from, relative(step.path, path))
    } else if (step.from && within(step.from, path)) return false
  }
  return await exists(fs, path)
}

export function editFailure(step: string, err: unknown): false {
  const raw: unknown = (err as NodeJS.ErrnoException | null)?.code
  const code = typeof raw === "string" ? raw : err instanceof Error ? /^(E[A-Z0-9_]+):/.exec(err.message)?.[1] : undefined
  const safe = code && /^(E[A-Z0-9_]{2,24}|ROLLBACK_FAILED)$/.test(code) ? code : "FAILED"
  console.warn(`WorkspaceEdit ${step} failed (${safe})`)
  return false
}

export async function applyResources(fs: HostFs, ops: readonly WorkspaceFileOp[], approve: (paths: string[]) => Promise<boolean>): Promise<boolean> {
  let step = "preflight"
  try {
    // Freeze paths and options before any asynchronous prompt or service call.
    const changes = ops.map(op => ({ ...op, options: { ...op.options } }))
    const labels = changes.map(op => {
      const name = pathOf(op.type === "rename" ? op.to : op.uri)
      const source = op.type === "rename" ? pathOf(op.from) + " → " : ""
      return op.type + " " + source + name + (op.options.overwrite ? " (overwrite)" : "")
    })
    if (changes.some(op => needsConfirmation(op) || op.options.overwrite) && !await approve(labels)) return false
    return await execute(fs, changes, type => { step = type })
  } catch (err) { return editFailure(step, err) }
}

async function execute(fs: HostFs, ops: readonly WorkspaceFileOp[], enter: (type: string) => void): Promise<boolean> {
  const steps: Step[] = []
  for (const op of ops) {
    enter(["create", "rename", "delete"].includes(op.type) ? op.type : "unsupported")
    const opts = op.options ?? {}
    const path = pathOf(op.type === "rename" ? op.to : op.uri)
    const from = op.type === "rename" ? pathOf(op.from) : undefined
    if (op.type === "delete") {
      if (!(await planned(fs, steps, path))) {
        if (opts.ignoreIfNotExists) continue
        return editFailure("delete", { code: "ENOENT" })
      }
    } else {
      if (!["create", "rename"].includes(op.type)) return false
      if (!opts.overwrite && await planned(fs, steps, path)) {
        if (opts.ignoreIfExists) continue
        return editFailure(op.type, { code: "EEXIST" })
      }
      if (from && !(await planned(fs, steps, from))) return editFailure("rename", { code: "ENOENT" })
      if (!from && !opts.overwrite && !fs.createExclusive) return false
    }
    steps.push({ op, path, from })
  }

  for (const { op, path, from } of steps) {
    enter(["create", "rename", "delete"].includes(op.type) ? op.type : "unsupported")
    const opts = op.options ?? {}
    if (from) await fs.rename(from, path, opts.overwrite ?? false)
    else if (op.type === "delete") await fs.delete(path, opts.recursive ?? false, true)
    else {
      const source = opts.contents
      const bytes = source instanceof Uint8Array ? source : source ? await source.data() : new Uint8Array()
      if (!(bytes instanceof Uint8Array)) return false
      if (opts.overwrite) await fs.writeFile(path, bytes)
      else if (fs.createExclusive) await fs.createExclusive(path, bytes)
      else return false
    }
  }
  return true
}
