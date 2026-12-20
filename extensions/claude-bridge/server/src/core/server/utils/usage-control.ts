import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import os from 'node:os'
import { emptyPlanUsage, finalizePlanUsage } from './plan-usage'
import type { PlanUsageData } from '@kamin/bridge-contracts/plan-usage'
import { registeredTimers } from '../../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.server.utils.usage-control')

/** Claude Code 2.1.328's own /usage control request. No user or model turn. */
export function captureControlUsage(command: string, env: Record<string, string>): Promise<PlanUsageData> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      command,
      ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      {
        cwd: os.homedir(),
        env,
        windowsHide: true,
        shell: process.platform === 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    let done = false
    let exited = false
    const decoder = new StringDecoder('utf8')
    let buffer = ''
    let bytes = 0
    let version: string | null = null
    const finish = (data?: PlanUsageData, error = 'Claude usage control request failed') => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (!exited) proc.kill()
      if (data) resolve(data)
      else reject(new Error(error))
    }
    const timer = setTimeout(() => finish(undefined, 'Claude usage control request timed out'), 12_000)
    const send = (id: string, subtype: string, extra = {}) => {
      if (done || exited) return
      proc.stdin.write(
        JSON.stringify({
          type: 'control_request',
          request_id: id,
          request: { subtype, ...extra },
        }) + '\n',
      )
    }
    // stdout may still deliver the final response between exit and close.
    proc.once('exit', () => {
      exited = true
    })
    proc.once('close', () => {
      exited = true
      finish()
    })
    for (const stream of [proc, proc.stdin, proc.stdout, proc.stderr]) stream.on('error', () => finish())
    // Drain stderr, but never publish arbitrary CLI output (it may contain account data).
    proc.stderr.on('data', () => {})
    proc.stdout.on('data', (chunk: Buffer) => {
      if (done) return
      bytes += chunk.length
      if (bytes > 1024 * 1024) {
        finish(undefined, 'Claude usage control output exceeded its limit')
        return
      }
      let start = buffer.length
      buffer += decoder.write(chunk)
      let end: number
      while (!done && (end = buffer.indexOf('\n', start)) >= 0) {
        start = 0
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (!message || typeof message !== 'object' || message.type !== 'control_response') continue
        const reply = message.response
        if (reply?.subtype !== 'success') {
          finish()
          return
        }
        if (reply.request_id === 'initialize') {
          send('version', 'get_binary_version')
          send('usage', 'get_usage', { skip_behaviors: true })
        } else if (reply.request_id === 'version') {
          const value = reply.response?.version
          if (typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value)) version = value
        } else if (reply.request_id === 'usage') {
          finish(parseControlUsage(reply.response, version))
        }
      }
    })
    send('initialize', 'initialize')
  })
}

export function parseControlUsage(raw: unknown, version: string | null): PlanUsageData {
  const data = emptyPlanUsage()
  data.claudeCodeVersion = version
  if (!raw || typeof raw !== 'object') return data
  const response = raw as Record<string, any>
  const limits = response.rate_limits
  if (!response.rate_limits_available || !limits || typeof limits !== 'object') {
    data.reason = 'Claude Code cannot read plan limits for this account (rate_limits_available is false)'
    return data
  }
  const add = (id: string, label: string, value: any, model?: string) => {
    if (
      !value ||
      typeof value.utilization !== 'number' ||
      !Number.isFinite(value.utilization) ||
      value.utilization < 0 ||
      value.utilization > 100
    )
      return
    const reset = typeof value.resets_at === 'string' ? Date.parse(value.resets_at) : NaN
    data.windows.push({
      id,
      label,
      ...(model ? { model } : {}),
      percent: value.utilization,
      resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
      resetText: null,
      observedAt: data.observedAt,
      source: 'control',
      freshness: 'fresh',
      reason: Number.isFinite(reset) ? null : 'reset-timestamp-unavailable',
    })
  }
  add('five_hour', '5-hour limit', limits.five_hour)
  add('seven_day', 'Weekly limit', limits.seven_day)
  // model_scoped supplies the actual server labels (e.g. Fable); no renamed models.
  if (Array.isArray(limits.model_scoped))
    for (const model of limits.model_scoped.slice(0, 14)) {
      if (typeof model?.display_name !== 'string' || !model.display_name.trim()) continue
      const name = model.display_name.trim().slice(0, 64)
      add(`seven_day_model:${name.toLowerCase()}`, `Week (${name})`, model, name)
    }
  // Older structured CLI replies expose only these fixed model buckets.
  if (!Array.isArray(limits.model_scoped))
    for (const [key, name] of [
      ['seven_day_opus', 'Opus'],
      ['seven_day_sonnet', 'Sonnet'],
    ]) {
      add(`seven_day_model:${name!.toLowerCase()}`, `Week (${name})`, limits[key!], name)
    }
  data.reason =
    limits.five_hour === null ? '5-hour limit is not reported by Claude Code (rate_limits.five_hour is null)' : null
  return finalizePlanUsage(data)
}
