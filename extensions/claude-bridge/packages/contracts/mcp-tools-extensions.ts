// The agent's tools for what extends it: plugins, skills, agents, commands and
// connectors of the host (`extensions:*`). Every request carries these texts.
import { READ_ONLY } from './mcp-tool-annotations.js'

export const EXTENSION_TOOLS = [
  {
    name: 'BridgeExtensions',
    annotations: READ_ONLY,
    description: `What the user has installed for the agents in KBridge: plugins, skills, agents, commands, connectors (MCP servers). list: what there is, on or off, and what is broken. check: the same read anew, with every engine; with id it also starts that extension's connectors and names their tools. search: plugins of the user's marketplaces that can be installed.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'check', 'search'] },
        kind: { type: 'string', enum: ['plugin', 'skill', 'agent', 'command', 'connector'], description: 'list, check: only this kind.' },
        id: { type: 'string', description: 'list, check: this one with its parts, by the id that list gives.' },
        query: { type: 'string', description: 'search: words that the name, description or keywords hold. None: all.' },
      },
      required: ['action'],
    },
  },
]
