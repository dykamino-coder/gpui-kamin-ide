import { randomUUID } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { renameWithRetry } from "../rename.js"

export function settingsPath(folder: string): string {
  return join(folder, ".vscode", "settings.json")
}

export async function readSettings(path: string): Promise<string | undefined> {
  try { return await readFile(path, "utf8") }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

// A warm layer is good enough for display. Before replacing a whole key
// (especially an array), check the version the caller actually edited.
export async function writeSetting(
  folder: string, key: string, value: unknown, expected: unknown, publish: (text: string) => void,
): Promise<void> {
  const path = settingsPath(folder)
  const original = await readSettings(path)
  const text = original ?? "{}"
  const errors: ParseError[] = []
  const parsed: unknown = parse(text, errors, { allowTrailingComma: true, allowEmptyContent: true })
  if (errors.length || (parsed !== undefined && (!parsed || typeof parsed !== "object" || Array.isArray(parsed)))) {
    throw new Error("Cannot update invalid .vscode/settings.json")
  }
  const current = (parsed as Record<string, unknown> | undefined)?.[key]
  function conflict(latest: string | undefined): never {
    publish(latest ?? "{}")
    throw new Error(`Workspace setting '${key}' changed on disk. Read the settings again before saving.`)
  }
  if (!isDeepStrictEqual(current, expected) && !isDeepStrictEqual(current, value)) conflict(original)

  // Preserve unrelated keys, comments and formatting. Never create a
  // missing project root, even if it moved after the workspace event.
  const updated = applyEdits(text, modify(text, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }))
  try { await mkdir(dirname(path)) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, updated, { flag: "wx", flush: true })
    await renameWithRetry(tmp, path, async () => {
      const latest = await readSettings(path)
      if (latest !== original) conflict(latest)
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
  publish(updated)
}
