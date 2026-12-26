// The instrument of the live engine × client run (owner plan task 5): reads an
// engine's native journal and the tree Bridge built from it, and prints the
// verdict per child and field. Exit code 0 when they agree, 1 when they differ.
//
//   agent-tree-compare --engine claude      --native <session.jsonl> --bridge <session.jsonl>
//   agent-tree-compare --engine codex       --native <rollouts dir> [--root <thread id>] --bridge <session.jsonl>
//   agent-tree-compare --engine antigravity --native <brain dir> --root <conversation id> --bridge <session.jsonl>
//
// `--bridge` is the session journal Bridge wrote; its children are read from
// `<session>/subagents/`. `--client` names the client in the report heading.
import path from 'node:path'
import { antigravityNative } from './antigravity-native'
import { bridgeTree } from './bridge-tree'
import { claudeNative } from './claude-shape'
import { codexNative } from './codex-native'
import { compareTrees, markdownReport, type ChildFacts, type Comparison } from './facts'

const subagentsOf = (session: string) => path.join(session.replace(/\.jsonl$/, ''), 'subagents')

/** Each engine's native-journal reader, keyed by engine id: the knowledge of
 *  an engine's journal stays in its own reader file. */
const NATIVE_READERS: Record<string, (native: string, root?: string) => ChildFacts[]> = {
  claude: (native) => claudeNative(native, subagentsOf(native)),
  codex: codexNative,
  antigravity: antigravityNative,
}

export function nativeChildren(engine: string, native: string, root?: string): ChildFacts[] {
  const read = Object.hasOwn(NATIVE_READERS, engine) ? NATIVE_READERS[engine] : undefined
  if (!read) throw new Error(`unknown engine ${engine}: ${Object.keys(NATIVE_READERS).join(', ')}`)
  return read(native, root)
}

export async function compareSession(
  engine: string,
  native: string,
  bridge: string,
  root?: string,
): Promise<Comparison> {
  return compareTrees(engine, nativeChildren(engine, native, root), await bridgeTree(bridge, subagentsOf(bridge)))
}

export async function main(argv: string[], print: (text: string) => void = console.log): Promise<number> {
  const arg = (name: string) => {
    const at = argv.indexOf(`--${name}`)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const engine = arg('engine')
  const native = arg('native')
  const bridge = arg('bridge')
  if (!engine || !native || !bridge) {
    print(
      'usage: agent-tree-compare --engine <claude|codex|antigravity> --native <path> --bridge <session.jsonl> [--root <id>] [--client <name>] [--json]',
    )
    return 2
  }
  const result = await compareSession(engine, native, bridge, arg('root'))
  print(argv.includes('--json') ? JSON.stringify(result, null, 2) : markdownReport(result, arg('client')))
  return result.ok ? 0 : 1
}
