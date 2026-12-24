// The language-server tools of the Bridge MCP catalog.
import { READ_ONLY } from './mcp-tool-annotations.js'

const LSP_POSITION = {
  type: 'object',
  properties: {
    file: { type: 'string', description: 'Absolute path on the client.' },
    line: { type: 'integer', minimum: 0, description: 'Zero-based line.' },
    character: { type: 'integer', minimum: 0, description: 'Zero-based UTF-16 column. Defaults to 0.' },
  },
  required: ['file', 'line'],
}

export const LSP_TOOLS = [
  // ─── LSP — backed by plugin-provided language servers (client side) ────
  //
  // These tools are always advertised; when neither a plugin server nor a
  // KaminIDE extension serves the file they return an error, and Claude falls
  // back to Grep/Read. An empty result always comes from a server that looked.
  // Positions are zero-based (LSP convention), NOT one-based like our
  // internal file tools.
  {
    name: 'LspDiagnostics',
    annotations: READ_ONLY,
    description:
      'Current diagnostics for a file. Each text row includes severity, file:line:column (one-based) and message. Source and code are included when available.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Absolute path to a file. Relative paths are rejected.' },
      },
      required: ['file'],
    },
  },
  {
    name: 'LspHover',
    annotations: READ_ONLY,
    description:
      'Type and documentation for a symbol. The result header uses one-based line and column. Subtract one from Grep line numbers for input.',
    inputSchema: LSP_POSITION,
  },
  {
    name: 'LspDefinition',
    annotations: READ_ONLY,
    description:
      'Find definitions of a symbol across files. Returns one URI:line:column per text row, with one-based line and column.',
    inputSchema: LSP_POSITION,
  },
  {
    name: 'LspReferences',
    annotations: READ_ONLY,
    description:
      'Find references to a symbol, including its declaration. Returns one URI:line:column per text row, with one-based line and column.',
    inputSchema: LSP_POSITION,
  },
]
