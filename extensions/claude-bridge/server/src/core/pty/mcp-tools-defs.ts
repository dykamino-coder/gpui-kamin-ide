// Canonical tools/list schemas. Keep these pure data for CLI and server consumers.
import { COMMAND_LIMITS, SHELL_INPUT } from './shell-contract.js'
import { TODO_STATUSES, toolsForRoute } from '@kamin/bridge-contracts/client-tools'
import { TODO_ID } from '@kamin/bridge-contracts/todos'

import {
  GLOB_DISPLAY_LIMIT,
  GLOB_LIST_LIMIT,
  GREP_RANGES,
  READ_LINES,
  READ_MEDIA,
  READ_LINE_LENGTH,
  READ_LINE_LIMIT,
  READ_TEXT_BYTES,
} from '@kamin/bridge-contracts/file-tool-contract'

/** MCP tool annotation (spec 2025-03-26): the tool does not modify its
 *  environment — no files, processes or repository state. An engine's plan
 *  mode lets only such tools run (antigravity-launch.ts PreToolUse). */
export const READ_ONLY = { readOnlyHint: true } as const

const FILE_PATH = {
  type: 'string',
  minLength: 1,
  description: 'Absolute or relative to the session cwd.',
} as const
const RELATIVE_PATHS = {
  type: 'boolean',
  description: 'Show paths under the session cwd relative to it. Others stay absolute. Default false.',
} as const
const LSP_POSITION = {
  type: 'object',
  properties: {
    file: { type: 'string', description: 'Absolute path on the client.' },
    line: { type: 'integer', minimum: 0, description: 'Zero-based line.' },
    character: { type: 'integer', minimum: 0, description: 'Zero-based UTF-16 column. Defaults to 0.' },
  },
  required: ['file', 'line'],
}
const SHELL_GUIDANCE = `${COMMAND_LIMITS}
With MCP Tasks, foreground calls finish inline within two minutes or return a durable task. Background tasks notify on completion. Without Tasks, poll BashOutput for background results.`
export const POWERSHELL_GUIDANCE = `Each call starts fresh in the session working directory with -NonInteractive. Avoid prompts and interactive editors. Use & "path with spaces" for executables. Pipe objects with Where-Object or Select-Object. Use Glob/Grep for searches and Read/Edit/Write for files.
${SHELL_GUIDANCE}`
const BACKGROUND_ID = { type: 'string', description: 'Legacy run_in_background bash_id or background MCP task id.' }

export const MCP_TOOLS = [
  {
    name: 'preview_mount',
    description:
      'Mount a trusted Module Federation remote in the browser Bridge panel beside chat. Start its dev server in /workspace first. The entry must be an http://127.0.0.1:<port>/remoteEntry.js container-local URL; assets are proxied under /preview/remotes/<name>/ with webpack publicPath:auto. Configure HMR WebSocket pathname to that prefix plus /ws. Expose a React 19.3.1 component (default export) or mount(element, props) returning {update?, unmount()} or a cleanup function. Share react/react-dom 19.3.1 as strict singletons. Remotes run with the Bridge UI authority; only mount trusted code. Mount state survives closing and reopening the page.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Module Federation container name.' },
        entry: { type: 'string', description: 'Container-local HTTP remoteEntry URL, no credentials/query.' },
        exposedModule: { type: 'string', description: 'Exposed module key, e.g. ./Panel.' },
        props: { type: 'object', description: 'JSON props, at most 64 KiB.' },
        type: {
          type: 'string',
          enum: ['global', 'module'],
          description: 'Entry format; default global (webpack/rspack).',
        },
      },
      required: ['name', 'entry', 'exposedModule'],
    },
  },
  {
    name: 'preview_update',
    description: 'Replace the mounted micro-frontend props without reloading chat.',
    inputSchema: { type: 'object', properties: { props: { type: 'object' } }, required: ['props'] },
  },
  {
    name: 'preview_unmount',
    description: 'Unmount the browser Bridge micro-frontend panel. Does not stop its dev server.',
    inputSchema: { type: 'object', properties: {} },
  },
  // ── File system ─────────────────────────────────────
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
  // ── Shell ───────────────────────────────────────────
  {
    name: 'Bash',
    description: `Run Bash in a fresh shell at the session working directory. Double-quote paths containing spaces. Use Glob/Grep for searches and Read/Edit/Write for files.
${SHELL_GUIDANCE}
Output including task results is capped at 100 KB per stream. Filter more narrowly if truncated or redirect and Read in chunks.`,
    inputSchema: SHELL_INPUT,
  },
  {
    name: 'PowerShell',
    description: `Run PowerShell on the user's Windows host (pwsh or Windows PowerShell 5.1). Check $PSVersionTable.PSVersion before using 7+ syntax such as && or ||.
${POWERSHELL_GUIDANCE}`,
    inputSchema: SHELL_INPUT,
  },
  {
    name: 'BashOutput',
    annotations: READ_ONLY,
    description: `Poll a legacy Bash/PowerShell bash_id for new stdout/stderr since the previous poll and running status or exit code. Pass the MCP task ID as bash_id for status and final output when available.`,
    inputSchema: {
      type: 'object',
      properties: {
        bash_id: BACKGROUND_ID,
        filter: { type: 'string', description: 'Optional regex — only stdout lines matching it are returned.' },
      },
      required: ['bash_id'],
    },
  },
  {
    name: 'KillShell',
    description: `Stop a background MCP task or a legacy Bash/PowerShell shell by bash_id (SIGTERM to the POSIX process group, shell process termination on Windows).`,
    inputSchema: {
      type: 'object',
      properties: {
        bash_id: BACKGROUND_ID,
      },
      required: ['bash_id'],
    },
  },
  // ── Notebook ────────────────────────────────────────
  {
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
  },
  // ── Web ─────────────────────────────────────────────
  {
    name: 'WebFetch',
    annotations: READ_ONLY,
    description: `Fetch public content on the user's machine. HTML becomes Markdown and large results are truncated. No separate model processes the prompt. HTTPS upgrade is default. Localhost and private/internal destinations including redirects stay blocked even with allow_http.`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to fetch content from', format: 'uri' },
        prompt: {
          type: 'string',
          description: 'Context returned with the content.',
        },
        allow_http: {
          type: 'boolean',
          description: 'Allow public HTTP without HTTPS upgrade. Default false.',
        },
      },
      required: ['url', 'prompt'],
    },
  },
  // ── Git ─────────────────────────────────────────────
  {
    name: 'EnterWorktree',
    description: `Only on explicit user request, create .claude/worktrees/<name> in the client Git repo on branch worktree/<name> from HEAD. Returns path and branch. Use the path explicitly because session cwd stays unchanged.`,
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Optional worktree name using ASCII letters, digits, underscores and hyphens. Defaults to a random name.',
        },
      },
    },
  },
  {
    name: 'ExitWorktree',
    description: `Removes a worktree created by EnterWorktree under this project's .claude/worktrees after the user is finished with it. It must still be on its worktree/<name> branch. Keeps the branch and refuses local changes, untracked files and ignored files by default.`,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute worktree path returned by EnterWorktree.' },
        force: {
          type: 'boolean',
          description:
            'Discard local changes and files with git worktree remove --force. Only use with explicit user approval to discard them. Defaults to false.',
        },
      },
      required: ['path'],
    },
  },
  // ── UI — rendered as a widget in KaminIDE ──────────
  {
    name: 'AskUserQuestion',
    annotations: READ_ONLY,
    description: `Ask for needed clarification, preferences or decisions. Users can click choices or type an answer. Put any recommended choice first with suffix "(Recommended)". If unavailable or failing, ask briefly in text. Failure is not an answer or approval.`,
    inputSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: 'Array of questions to ask the user',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'The question text to display' },
              header: { type: 'string', description: 'Optional header/title for the question' },
              options: {
                type: 'array',
                description: 'Answer choices displayed as clickable buttons',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: 'Option text shown on button' },
                    description: { type: 'string', description: 'Additional description for the option' },
                    preview: { type: 'string', description: 'Preview text for the option' },
                  },
                  required: ['label'],
                },
              },
              multiSelect: { type: 'boolean', description: 'Allow selecting multiple options (default: false)' },
            },
            required: ['question'],
          },
        },
      },
      required: ['questions'],
    },
  },
  // NOTE: Agent, SendMessage, TaskCreate/Get/Update/List/Output/Stop,
  // EnterPlanMode, ExitPlanMode, Skill, ToolSearch, WebSearch
  // are native CLI tools. Drivers without native planning tools may advertise
  // the gateway EnterPlanMode/ExitPlanMode through their session catalog.
  // (TeamCreate/TeamDelete
  // were removed from the CLI in 2.1.178 — implicit single team per session.)

  // ── Notification & todo (bridge-side) ───────────────
  {
    name: 'PushNotification',
    annotations: READ_ONLY,
    description: `Send a desktop toast (in-app when focused, OS otherwise). Use sparingly for completion, important results or urgent prompts. No mobile push.`,
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'Notification body. Keep under ~200 chars — it must fit a small toast.',
        },
        title: { type: 'string', description: 'Optional notification title. Defaults to "Claude".' },
      },
      required: ['message'],
    },
  },
  {
    name: 'ShowWidget',
    annotations: READ_ONLY,
    description: `Render concise inline charts, diagrams or comparisons when clearer than Markdown. Avoid duplicating tables. Use self-contained HTML/CSS/SVG in Shadow DOM. Script elements do not execute. External resources are blocked. Data URI images and CSS animations work.
Use theme variables --text-primary, --text-secondary, --bg-surface, --bg-overlay, --accent-primary and --accent-action with var(). Reserve literal colors for contrasting data marks.`,
    inputSchema: {
      type: 'object',
      properties: {
        html: {
          type: 'string',
          description:
            'The self-contained HTML to render inline. Inline all CSS; use declarative HTML/SVG and no external resources.',
        },
        title: { type: 'string', description: 'Optional caption shown above the widget.' },
        height: {
          type: 'number',
          description:
            'Optional cap on the widget height in px — it scrolls if the content is taller. Omit for natural height.',
        },
      },
      required: ['html'],
    },
  },
  {
    name: 'TodoList',
    annotations: READ_ONLY,
    description: `Read this session's latest TodoWrite list only if missing from context.`,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'TodoWrite',
    annotations: READ_ONLY,
    description: `For tasks with 3+ steps, show progress by replacing this session's entire todo list. Always send the full updated list.`,
    inputSchema: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'Full ordered list of todos for this task.',
          items: {
            type: 'object',
            properties: {
              taskId: {
                type: 'string',
                pattern: TODO_ID.source,
                description:
                  'Assign a unique ID to each step. Keep it across edits and reordering for TaskCompleted hooks.',
              },
              content: { type: 'string', description: 'Imperative description of the step.' },
              status: { type: 'string', enum: [...TODO_STATUSES] },
              activeForm: {
                type: 'string',
                description: 'Optional present-tense form shown while in_progress (e.g. "Reading files").',
              },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['todos'],
    },
  },

  // ─── LSP — backed by plugin-provided language servers (client side) ────
  //
  // These tools are always advertised; when no plugin LSP knows the file's
  // extension they return an error, and Claude falls back to Grep/Read.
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

/** Names of every tool we advertise via tools/list. Derived from MCP_TOOLS so
 *  there's only one source of truth — when you add a tool to MCP_TOOLS it
 *  automatically appears here, and `getDisallowedBuiltinTools()` (session-env.ts)
 *  picks it up to deny the matching CLI native (so the model uses our MCP
 *  version instead of the CLI's own implementation). */
export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOLS.map((t) => t.name)

/** Bridge MCP tools with no native counterpart: denying their names blocks
 *  nothing, and Claude Code (2.1.304+) prints "Deny rule X matches no tool ·
 *  check for typos" for each one at startup. Only names that shadow a native
 *  tool are denied. */
export const BRIDGE_ONLY_MCP_TOOLS: ReadonlySet<string> = new Set(toolsForRoute('bridge'))

/** Bridge tools that replace the native tool of the same name. */
export const NATIVE_REPLACED_TOOL_NAMES: readonly string[] = MCP_TOOL_NAMES.filter(
  (name) => !BRIDGE_ONLY_MCP_TOOLS.has(name),
)
