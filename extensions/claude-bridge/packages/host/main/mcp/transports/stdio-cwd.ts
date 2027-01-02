import { firstDirectory, resolveWorkingDirectory } from '../../utils/working-directory'
import type { ExternalMcpServerConfig } from '../../../shared/types'

/** Directory a stdio server starts in: its configured directory, otherwise the
 *  root of the project that declares it, otherwise the user's home. A server
 *  of a project that is not there does not start (throws). Without an
 *  explicit `cwd` the child inherits the extension host's directory, which for
 *  the installed app is the application directory (INC-2026-0108). */
export function stdioWorkingDirectory(config: Pick<ExternalMcpServerConfig, 'workingDirectory' | 'projectRoot'>): string {
  return firstDirectory(config.workingDirectory) ?? resolveWorkingDirectory(config.projectRoot)
}
