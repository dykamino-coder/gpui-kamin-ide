// The session tools of the Bridge MCP catalog: preview panels, the web fetch,
// worktrees, questions to the person, notifications, widgets and the todo list.
import { TODO_STATUSES } from './client-tools.js'
import { TODO_ID } from './todos.js'
import { READ_ONLY } from './mcp-tool-annotations.js'

export const PREVIEW_TOOLS = [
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
]

export const WEB_WORKTREE_TOOLS = [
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
]

export const CHAT_TOOLS = [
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
]
