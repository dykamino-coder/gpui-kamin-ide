// The agent's tools for what extends it: plugins, skills, agents, commands and
// connectors of the host (`extensions:*`). Every request carries these texts.
import { READ_ONLY } from './mcp-tool-annotations.js'

export const EXTENSION_TOOLS = [
  {
    name: 'BridgeExtensions',
    annotations: READ_ONLY,
    description: `Plugins, skills, agents, commands and connectors (MCP servers) installed in KBridge. list: what there is, on or off, broken. check: read anew; with id also starts its connectors. search: plugins of the user's marketplaces.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'check', 'search'] },
        kind: { type: 'string', enum: ['plugin', 'skill', 'agent', 'command', 'connector'] },
        id: { type: 'string', description: 'From list: only it and its parts.' },
        query: { type: 'string', description: 'search: words.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'ManageBridgeExtension',
    description: `Changes an extension. The user approves each change on a card.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['install', 'update', 'enable', 'disable', 'remove'] },
        id: { type: 'string', description: 'From list. Not for install.' },
        source: { type: 'string', description: 'install: plugin@marketplace, https Git address, or folder in the working directory.' },
        ref: { type: 'string', description: 'Git branch, tag or commit.' },
        path: { type: 'string', description: 'Folder in the Git repository.' },
        replace: { type: 'boolean', description: 'install over the same id.' },
      },
      required: ['action'],
    },
  },
]
