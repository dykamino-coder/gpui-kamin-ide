// The tool schema A/B table (owner plan task 6): one row per scenario and
// BRIDGE_TOOL_SCHEMAS mode, medians over the runs, from the chats' Bridge
// journals (bench/tool-schema-transcript.ts). Journal files are named
// <scenario>.<mode>.<run>.jsonl, e.g. rare-tool.lazy.2.jsonl.
// Usage: npx tsx bench/tool-schema-scenarios.ts <dir> [--engine claude]
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pricingOf } from '../src/core/dashboard/controllers/engine-spend'
import { scenarioMetrics, type ScenarioMetrics } from './tool-schema-transcript'

const NAME = /^(?<scenario>[\w-]+)\.(?<mode>lazy|eager)\.(?<run>\d+)\.jsonl$/

function median(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null).sort((a, b) => a - b)
  return known.length ? known[Math.floor((known.length - 1) / 2)]! : null
}

function readJournal(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

export function scenarioTable(runs: Map<string, ScenarioMetrics[]>): string {
  const show = (value: number | null, digits = 0) => (value === null ? '–' : value.toFixed(digits))
  const rows = [...runs].sort(([a], [b]) => a.localeCompare(b))
  return [
    '| Scenario | Mode | Runs | First request tokens | Discovery steps | First tool s | Turn s | Cost USD |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(([key, list]) => {
      const [scenario, mode] = key.split('|')
      const ms = (pick: (m: ScenarioMetrics) => number | null) => median(list.map(pick))
      return `| ${scenario} | ${mode} | ${list.length} | ${show(ms((m) => m.firstRequestTokens))} | ${show(ms((m) => m.discoveries))} | ${show(seconds(ms((m) => m.firstToolMs)), 1)} | ${show(seconds(ms((m) => m.turnMs)), 1)} | ${show(
        ms((m) => m.costUsd),
        4,
      )} |`
    }),
  ].join('\n')
}

const seconds = (ms: number | null) => (ms === null ? null : ms / 1000)

function main(): void {
  const dir = process.argv[2]
  if (!dir) throw new Error('usage: npx tsx bench/tool-schema-scenarios.ts <dir>')
  const runs = new Map<string, ScenarioMetrics[]>()
  for (const name of readdirSync(dir)) {
    const match = NAME.exec(name)
    if (!match?.groups) continue
    const key = `${match.groups.scenario}|${match.groups.mode}`
    const list = runs.get(key) ?? []
    list.push(scenarioMetrics(readJournal(path.join(dir, name)), pricingOf))
    runs.set(key, list)
  }
  if (!runs.size) throw new Error(`no <scenario>.<lazy|eager>.<run>.jsonl journals in ${dir}`)
  console.log(scenarioTable(runs))
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main()
