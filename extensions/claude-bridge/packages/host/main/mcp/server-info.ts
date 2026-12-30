// A connector as the page shows it.
import type { ExternalMcpServerInfo } from '../../shared/types'
import type { LazyTools } from './lazy-tools'
import { serverIcon } from '../catalog-icons/registry'
import { startReport } from './start-report'
import type { McpServerState } from './transports/context'

/** The tools of a stopped connector, kept from its last run. */
type Cached = ReturnType<LazyTools['of']>

function serverTools(s: McpServerState, cached: Cached): Pick<ExternalMcpServerInfo, 'tools' | 'toolInfos' | 'onDemand'> {
  if (cached?.length) {
    return {
      onDemand: true,
      tools: cached.map(t => t.name),
      toolInfos: cached.map(({ name, description }) => ({ name, description })),
    }
  }
  return {
    tools: s.tools,
    toolInfos: s.tools.map(name => ({ name, description: s.toolSchemas.get(name)?.description })),
  }
}

export function serverInfo(s: McpServerState, cached: Cached): ExternalMcpServerInfo {
  return {
    ...s.config,
    iconKey: s.iconKey ?? serverIcon(s.config),
    status: s.status,
    ...serverTools(s, cached),
    resources: s.resources,
    resourceTemplates: s.resourceTemplates,
    prompts: s.prompts,
    error: s.error, warning: s.warning, protocolVersion: s.protocolVersion, revisionRefusal: s.revisionRefusal, start: startReport(s, cached?.length),
  }
}
