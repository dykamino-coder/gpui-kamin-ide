// The agent's tools for what extends it: plugins, skills, agents, commands and
// connectors of the host (`extensions:*`). Every request carries these texts.
import { READ_ONLY } from './mcp-tool-annotations.js'

export const EXTENSION_TOOLS = [
  {
    name: 'BridgeExtensions',
    annotations: READ_ONLY,
    description: `Plugins, skills, agents, commands and connectors (MCP servers) installed in KBridge. list: what there is, on or off, what is broken. check: read anew for every engine; with id also starts its connectors. search: installable plugins of the user's marketplaces.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'check', 'search'] },
        kind: { type: 'string', enum: ['plugin', 'skill', 'agent', 'command', 'connector'] },
        id: { type: 'string', description: 'An id of list: only it and its parts.' },
        query: { type: 'string', description: 'search: words. None: all.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'ManageBridgeExtension',
    description: `Changes an extension of BridgeExtensions. The user approves every change on a card first.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['install', 'update', 'enable', 'disable', 'remove'] },
        id: { type: 'string', description: 'All but install: the id that list gives.' },
        source: { type: 'string', description: 'install: plugin@marketplace, the https address of a Git repository, or a folder of the working directory.' },
        ref: { type: 'string', description: 'Git: branch, tag or commit.' },
        path: { type: 'string', description: 'Git: folder in the repository.' },
        replace: { type: 'boolean', description: 'install: put it in place of one with the same id.' },
      },
      required: ['action'],
    },
  },
]
