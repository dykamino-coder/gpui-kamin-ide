import fs from 'fs'
import path from 'path'

export type ConfigurationRejection = (source: string, error: unknown) => void

function copyOverlay(source: string, destination: string, reject?: ConfigurationRejection): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(source, { withFileTypes: true })
  } catch (error) {
    if (!reject) throw error
    reject(source, error)
    return
  }
  fs.mkdirSync(destination, { recursive: true })
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name)
    const destinationPath = path.join(destination, entry.name)
    if (entry.isDirectory()) {
      try {
        if (fs.existsSync(destinationPath) && !fs.statSync(destinationPath).isDirectory()) {
          fs.rmSync(destinationPath, { force: true })
        }
      } catch {
        fs.rmSync(destinationPath, { recursive: true, force: true })
      }
      copyOverlay(sourcePath, destinationPath, reject)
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
      fs.mkdirSync(path.dirname(destinationPath), { recursive: true })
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
): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const staging = fs.mkdtempSync(path.toNamespacedPath(`${path.resolve(destination)}.staging-`))
  let installed = false
  try {
    if (fs.existsSync(userSource)) {
      copyOverlay(userSource, staging, reject)
      installed = true
    }
    if (projectSource && fs.existsSync(projectSource)) {
      copyOverlay(projectSource, staging, reject)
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
