// The file tools of the Bridge MCP catalog: Read, Write, Edit, Glob, Grep and NotebookEdit.
import {
  GLOB_DISPLAY_LIMIT,
  GLOB_LIST_LIMIT,
  GREP_RANGES,
  READ_LINES,
  READ_MEDIA,
  READ_LINE_LENGTH,
  READ_LINE_LIMIT,
  READ_TEXT_BYTES,
} from './file-tool-contract.js'
import { READ_ONLY } from './mcp-tool-annotations.js'

const FILE_PATH = {
  type: 'string',
  minLength: 1,
  description: 'Absolute or relative to the session cwd.',
} as const
const RELATIVE_PATHS = {
  type: 'boolean',
  description: 'Show paths under the session cwd relative to it. Others stay absolute. Default false.',
} as const

export const FILE_TOOLS = [
  {
    name: 'Read',
    annotations: READ_ONLY,
    description: `Read from the user's filesystem by absolute path or relative to the session working directory. Supports numbered text, Jupyter cells and PNG/JPEG/GIF/WebP. PDF rendering is not implemented.
Default ${READ_LINE_LIMIT} lines, truncated at ${READ_LINE_LENGTH} characters each. Page with offset and limit within ${READ_TEXT_BYTES / 1024} KiB formatted. Use byte_offset and byte_limit for bridge-media:// (base64) and bridge-upload:// (UTF-8 text) attachments; follow next_byte_offset until eof.`,
    inputSchema: {
      type: 'object',
      properties: {
        file_path: FILE_PATH,
        ...READ_LINES,
        ...READ_MEDIA,
      },
      required: ['file_path'],
    },
  },
  {
    name: 'Write',
    description:
      'Create a file or replace its entire contents. Read existing files first to preserve user changes. Prefer Edit for partial changes.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: FILE_PATH,
        content: { type: 'string', description: 'The content to write to the file' },
      },
      required: ['file_path', 'content'],
    },
  },
  {
    name: 'Edit',
    description:
      'Read the current file before editing. Supply a unique old_string or set replace_all to change every match. An empty old_string can create a missing file.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: FILE_PATH,
        old_string: { type: 'string', description: 'The text to replace' },
        new_string: { type: 'string', description: 'The text to replace it with (must be different from old_string)' },
        replace_all: {
          type: 'boolean',
          description: 'Replace all occurrences of old_string (default false)',
          default: false,
        },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'Glob',
    annotations: READ_ONLY,
    description: `Find files by name, newest first. Use patterns such as **/*.js or src/**/*.ts. Name node_modules explicitly to search dependencies. Returns up to ${GLOB_DISPLAY_LIMIT} paths ranked among the first ${GLOB_LIST_LIMIT} listed. Narrow the pattern or path if capped.`,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'The glob pattern to match files against' },
        path: { type: 'string', description: 'Directory to search. Defaults to the working directory.' },
        relative_paths: RELATIVE_PATHS,
      },
      required: ['pattern'],
    },
  },
  {
    name: 'Grep',
    annotations: READ_ONLY,
    description: `Search file contents with ripgrep regex. Escape literal braces. For large trees set glob to !**/node_modules/** and narrow path, glob or type if truncated. Page with head_limit and offset. Newest-first file ranking still scans the matching tree. Without ripgrep, ignore files, type, multiline and context are unsupported.`,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'ripgrep regex' },
        path: { type: 'string', description: 'File or directory to search in. Defaults to current working directory.' },
        relative_paths: RELATIVE_PATHS,
        output_mode: {
          type: 'string',
          enum: ['content', 'files_with_matches', 'count'],
          description: 'Default files_with_matches (newest first). Use content for lines or count for counts.',
        },
        glob: { type: 'string', description: 'Glob pattern to filter files (e.g. "*.js", "*.{ts,tsx}")' },
        type: {
          type: 'string',
          description: 'File type to search (e.g., js, py, rust). More efficient than glob for standard file types.',
        },
        multiline: {
          type: 'boolean',
          description: 'Enable multiline mode where . matches newlines and patterns can span lines. Default: false.',
        },
        '-i': { type: 'boolean', description: 'Case insensitive search' },
        ...GREP_RANGES,
        '-n': { type: 'boolean', description: 'Show line numbers in content mode. Defaults to true.' },
      },
      required: ['pattern'],
    },
  },
]

export const NOTEBOOK_EDIT_TOOL = {
  name: 'NotebookEdit',
  description:
    'Edit, insert, or delete a cell in a Jupyter notebook (.ipynb file). Supports code and markdown cells. You must Read the notebook first.',
  inputSchema: {
    type: 'object',
    properties: {
      notebook_path: { type: 'string', description: 'Absolute path to the notebook file' },
      cell_id: { type: 'string', description: 'Cell ID shown by Read. Use cell_number for cells without IDs.' },
      cell_number: { type: 'integer', minimum: 0, description: 'Zero-based index. Must agree with cell_id.' },
      new_source: { type: 'string', description: 'Required for replace and insert. Omit for delete.' },
      cell_type: { type: 'string', enum: ['code', 'markdown'], description: 'Type of cell' },
      edit_mode: {
        type: 'string',
        enum: ['replace', 'insert', 'delete'],
        description:
          'Replace (default) or delete the selected cell. Insert before it, or append without a selector. Insert requires cell_type.',
      },
    },
    required: ['notebook_path'],
  },
}
