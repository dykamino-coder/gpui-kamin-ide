import { findPackageJSON } from 'node:module'
import path from 'node:path'

/** The directory of the server's package.json: a checkout, or /app in the
 *  image. The image runs one built file (build.mjs), so a path relative to a
 *  source module exists only in a checkout; files are named from here. */
export const APP_ROOT = path.dirname(findPackageJSON(import.meta.url)!)
