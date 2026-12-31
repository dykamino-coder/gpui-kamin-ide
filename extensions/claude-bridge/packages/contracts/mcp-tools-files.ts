// The file tools of the Bridge MCP catalog: Read, Write, Edit, Glob, Grep and NotebookEdit.
import {
  GLOB_DISPLAY_LIMIT,
  GLOB_LIST_LIMIT,
  GREP_RANGES,
  READ_LINES,
  READ_MEDIA,
  MEDIA_URI,
  MESSAGE_FILE_URI,
  READ_LINE_LENGTH,
  READ_LINE_LIMIT,
  READ_TEXT_BYTES,
} from './file-tool-contract.js'
import { READ_ONLY } from './mcp-tool-annotations.js'

// Client hosts validate the same bounds without loading the catalog text.
function describeRanges<T extends Record<string, object>>(ranges: T, labels: Record<keyof T, string>) {
  const result = {} as { [K in keyof T]: T[K] & { description: string } }
  for (const key in ranges) result[key] = { ...ranges[key], description: labels[key] }
  return result
}

const FILE_PATH = {
  type: 'string',
  minLength: 1,
  description: 'Absolute or relative to the session cwd.',
} as const
const RELATIVE_PATHS = {
  type: 'boolean',
  description: 'Use relative paths inside cwd only. Default false.',
} as const

export function readToolDescription(place?: string): string {
  const source = place ? ` from the filesystem of ${place}` : ''
  return `Read numbered text, Jupyter cells or PNG/JPEG/GIF/WebP${source} by absolute path or relative to the session working directory. PDF rendering is not implemented.
Default ${READ_LINE_LIMIT} lines of at most ${READ_LINE_LENGTH} characters. For notebooks, offset/limit count source and output lines, images and 4096-character line fragments. Follow the returned offset to continue. Page with offset/limit up to ${READ_TEXT_BYTES / 1024} KiB formatted. For ${MEDIA_URI} (base64) or ${MESSAGE_FILE_URI} (UTF-8), page with byte_offset/byte_limit.`
}

export const FILE_TOOLS = [
  {
    name: 'Read',
    annotations: READ_ONLY,
    description: readToolDescription(),
    inputSchema: {
      type: 'object',
      properties: {
        file_path: FILE_PATH,
        ...describeRanges(READ_LINES, {
          offset: 'First line (1-based, 0 also means 1).',
          limit: 'Line count.',
        }),
        ...describeRanges(READ_MEDIA, {
          byte_offset: 'Attachment offset in bytes (0-based).',
          byte_limit: 'Maximum attachment bytes to read.',
        }),
      },
      required: ['file_path'],
    },
  },
  {
    name: 'Write',
    description:
      'Create or overwrite a file. Before overwriting, use Read on the current file (any page). Read again if it changed. Use Edit for partial changes.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: FILE_PATH,
        content: { type: 'string', description: 'Full file contents.' },
      },
      required: ['file_path', 'content'],
    },
  },
  {
    name: 'Edit',
    description:
      'Read first. Match a unique old_string or use replace_all. Empty old_string can create a missing file.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: FILE_PATH,
        old_string: { type: 'string', description: 'The text to replace' },
        new_string: { type: 'string', description: 'Replacement must differ from old_string.' },
        replace_all: {
          type: 'boolean',
          description: 'Replace all matches.',
          default: false,
        },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'Glob',
    annotations: READ_ONLY,
    description: `Return up to ${GLOB_DISPLAY_LIMIT} paths, newest first among the first ${GLOB_LIST_LIMIT} listed. Name node_modules explicitly. Narrow path or pattern if capped.`,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob, e.g. src/**/*.ts.' },
        path: { type: 'string', description: 'Directory (default cwd).' },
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
        path: { type: 'string', description: 'File or directory (default cwd).' },
        relative_paths: RELATIVE_PATHS,
        output_mode: {
          type: 'string',
          enum: ['content', 'files_with_matches', 'count'],
          description: 'Default files_with_matches (newest first). Use content for lines or count for counts.',
        },
        glob: { type: 'string', description: 'File glob, e.g. "*.{ts,tsx}".' },
        type: {
          type: 'string',
          description: 'Prefer a known file type (js, py, rust) over glob.',
        },
        multiline: {
          type: 'boolean',
          description: 'Match across lines, including . for newline. Default false.',
        },
        '-i': { type: 'boolean', description: 'Case insensitive search' },
        ...describeRanges(GREP_RANGES, {
          '-A': 'Lines after each match in content mode.',
          '-B': 'Lines before each match in content mode.',
          '-C': 'Overrides context.',
          context: 'Lines on both sides of a match. Overrides -A and -B.',
          head_limit: 'Page size in lines or entries. Zero disables pagination.',
          offset: 'Lines or entries to skip before head_limit.',
        }),
        '-n': { type: 'boolean', description: 'Show line numbers in content mode. Defaults to true.' },
      },
      required: ['pattern'],
    },
  },
]

export const NOTEBOOK_EDIT_TOOL = {
  name: 'NotebookEdit',
  description:
    'Read the Jupyter notebook (.ipynb) before editing a code or markdown cell.',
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
