import fs from 'fs'
import path from 'path'

export type ConfigurationRejection = (source: string, error: unknown) => void

/** Render canonical skill declarations in the private generation. Other files
 * (including executable assets) stay on the normal file-copy path. */
export type SkillRenderer = (source: string, name: string) => string

function copyOverlay(
  source: string,
  destination: string,
  reject?: ConfigurationRejection,
  render?: SkillRenderer,
  markdown = false,
  nested = false,
): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(source, { withFileTypes: true })
  } catch (error) {
    if (!reject) throw error
    reject(source, error)
    return
  }
  if (nested) fs.mkdirSync(destination, { recursive: true })
  const names = new Set(entries.map((entry) => entry.name))
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name)
    // Normalize before overlaying. On case-insensitive filesystems overwriting
    // SKILL.md with skill.md can otherwise preserve the old directory entry.
    const declaration = render && nested && entry.isFile() && entry.name.toLowerCase() === 'skill.md'
    // The menu offers `x.MD` as /x; Claude Code reads commands and agents from `.md` only.
    const lower = markdown && !entry.isDirectory() ? entry.name.replace(/\.md$/i, '.md') : entry.name
    if (lower !== entry.name && names.has(lower)) continue
    const destinationPath = path.join(destination, declaration ? 'SKILL.md' : lower)
    if (entry.isDirectory()) {
      try {
        if (fs.existsSync(destinationPath) && !fs.statSync(destinationPath).isDirectory()) {
          fs.rmSync(destinationPath, { force: true })
        }
      } catch {
        fs.rmSync(destinationPath, { recursive: true, force: true })
      }
      copyOverlay(sourcePath, destinationPath, reject, render, markdown, true)
    } else {
      // Read failures belong to this source component. Destination failures
      // remain infrastructure failures and must not publish a partial snapshot.
      let mode: number
      try {
        fs.accessSync(sourcePath, fs.constants.R_OK)
        mode = fs.statSync(sourcePath).mode
      } catch (error) {
        if (!reject) throw error
        reject(sourcePath, error)
        continue
      }
      try {
        if (fs.existsSync(destinationPath) && fs.statSync(destinationPath).isDirectory()) {
          fs.rmSync(destinationPath, { recursive: true, force: true })
        }
      } catch {
        fs.rmSync(destinationPath, { recursive: true, force: true })
      }
      if (declaration) {
        let content: string
        try {
          content = render(sourcePath, path.basename(source))
        } catch (error) {
          if (!reject || (error as NodeJS.ErrnoException).syscall) throw error
          // An invalid project override must not expose the shadowed user skill.
          fs.rmSync(destinationPath, { force: true })
          reject(sourcePath, error)
          continue
        }
        fs.writeFileSync(destinationPath, content, { mode: 0o600 })
        continue
      }
      fs.copyFileSync(sourcePath, destinationPath)
      fs.chmodSync(destinationPath, mode)
    }
  }
}

/** Build an exact user + project skills snapshot in a staging directory and
 * replace the session-local tree only after the overlay is complete. */
export function replaceSkillsOverlay(
  destination: string,
  userSource: string,
  projectSource?: string | null,
  reject?: ConfigurationRejection,
  render?: SkillRenderer,
  markdown = false,
): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const staging = fs.mkdtempSync(path.toNamespacedPath(`${path.resolve(destination)}.staging-`))
  let installed = false
  try {
    if (fs.existsSync(userSource)) {
      copyOverlay(userSource, staging, reject, render, markdown)
      installed = true
    }
    if (projectSource && fs.existsSync(projectSource)) {
      copyOverlay(projectSource, staging, reject, render, markdown)
      installed = true
    }

    fs.rmSync(destination, { recursive: true, force: true })
    if (installed) fs.renameSync(staging, destination)
    else fs.rmSync(staging, { recursive: true, force: true })
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true })
    throw err
  }
}
