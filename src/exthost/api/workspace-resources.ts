//! Validate the sequential filesystem view before running any destructive steps.
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { URI } from "vscode-uri"
import type { WorkspaceTarget } from "../api-kaminide.js"
import type { HostFs } from "../host-services.js"
import type { WorkspaceFileOp, WorkspaceFileOpOptions } from "./classes-core.js"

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
async function planned(fs: HostFs, steps: Step[], path: string): Promise<string | Uint8Array | undefined> {
  for (const step of steps.toReversed()) {
    if (within(step.path, path)) {
      if (!step.from) {
        const data = step.op.options?.contents
        return step.op.type === "create" && !relative(step.path, path) && data instanceof Uint8Array ? data : undefined
      }
      path = join(step.from, relative(step.path, path))
    } else if (step.from && within(step.from, path)) return undefined
  }
  return await exists(fs, path) ? path : undefined
}

export function editFailure(step: string, err: unknown): false {
  const raw: unknown = (err as NodeJS.ErrnoException | null)?.code
  const code = typeof raw === "string" ? raw : err instanceof Error ? /^(E[A-Z0-9_]+):/.exec(err.message)?.[1] : undefined
  const safe = code && /^(E[A-Z0-9_]{2,24}|ROLLBACK_FAILED)$/.test(code) ? code : "FAILED"
  console.warn(`WorkspaceEdit ${step} failed (${safe})`)
  return false
}

export type Approve = (files: WorkspaceTarget[]) => Promise<boolean>

export async function applyResources(fs: HostFs, ops: readonly WorkspaceFileOp[], approve: Approve): Promise<boolean> {
  let step = "preflight"
  let bin: ReturnType<NonNullable<HostFs["recycler"]>> | undefined
  try {
    const changes = ops.map(op => ({
      op: { ...op, options: { ...op.options } },
      path: pathOf(op.type === "rename" ? op.to : op.uri),
      from: op.type === "rename" ? pathOf(op.from) : undefined,
    }))
    const guarded = changes.some(s => needsConfirmation(s.op))
    if (guarded && !await approve(changes.map(({ op, path, from }) => ({
      path,
      action: (from ? `Rename from ${  from}` : op.type === "delete" ? "Delete" : "Create")
        + (op.options.overwrite ? " (replace if different)" : ""),
    })))) return false
    const steps: Step[] = []
    const replacements: WorkspaceTarget[] = []
    for (const change of changes) {
      const { op, path, from } = change
      step = op.type
      const opts = op.options
      const target = await planned(fs, steps, path)
      if (op.type === "delete") {
        if (!target) {
          if (opts.ignoreIfNotExists) continue
          return editFailure("delete", { code: "ENOENT" })
        }
      } else {
        if (!["create", "rename"].includes(op.type)) return false
        if (!opts.overwrite && target) {
          if (opts.ignoreIfExists) continue
          return editFailure(step, { code: "EEXIST" })
        }
        const source = from ? await planned(fs, steps, from) : await contents(opts.contents)
        if (!source) return editFailure("rename", { code: "ENOENT" })
        if (source instanceof Uint8Array) opts.contents = source
        // Never overwrite an unobserved arrival after a missing-target check.
        opts.overwrite = !!target
        if (!from && !target && !fs.createExclusive) return false
        if (target) {
          const same = await equal(fs, source, target)
          if (same && !from) continue
          if (!same) replacements.push({ path, action: `Replace with ${  from ?? `${(source as Uint8Array).length  } bytes`}` })
        }
      }
      steps.push(change)
    }
    if (!guarded && replacements.length && !await approve(replacements)) return false
    for (const { op, path, from } of steps) {
      step = op.type
      const opts = op.options ?? {}
      if (from) await fs.rename(from, path, opts.overwrite ?? false)
      else if (op.type === "delete") {
        bin ??= fs.recycler?.()
        if (bin) await bin.put(path, opts.recursive ?? false)
        else await fs.delete(path, opts.recursive ?? false, true)
      } else if (opts.contents instanceof Uint8Array) {
        if (opts.overwrite) await fs.writeFile(path, opts.contents)
        else if (fs.createExclusive) await fs.createExclusive(path, opts.contents)
        else return false
      } else return false
    }
    return true
  } catch (err) { return editFailure(step, err) }
  finally { bin?.close() }
}

async function contents(data: WorkspaceFileOpOptions["contents"]): Promise<Uint8Array> {
  const bytes = data instanceof Uint8Array ? data : data ? await data.data() : new Uint8Array()
  if (!(bytes instanceof Uint8Array)) throw new Error("Expected file data")
  return Uint8Array.from(bytes)
}

async function equal(fs: HostFs, a: string | Uint8Array, b: string | Uint8Array): Promise<boolean> {
  if (a === b) return true
  const read = async (v: string | Uint8Array) => typeof v !== "string" ? v
    : (await fs.stat(v)).type === "file" ? await fs.readFile(v) : undefined
  const [left, right] = await Promise.all([read(a), read(b)])
  return !!left && !!right && left.length === right.length && left.every((n, i) => right[i] === n)
}
