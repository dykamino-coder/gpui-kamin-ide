export type SettingKey =
  | 'engineEnablement'
  | 'httpProxy'
  | 'httpsProxy'
  | 'noProxy'
  | 'githubReleasesMirror'
  | 'caCert'
  | 'maxConcurrent'
  | 'logLevel'
  | 'maxConcurrentOpus'
  | 'maxConcurrentSonnet'
  | 'maxConcurrentHaiku'
  | 'loopDetection'
  | 'loopMinRepeats'
  | 'keepToolResults'
  | 'toolResultMax'
  | 'compression'
  | 'maxRequests'
  | 'sessionCache'
  | 'sendCutIn'

export const ENV_MAP: Record<SettingKey, string | null> = {
  engineEnablement: null,
  httpProxy: 'CLAUDE_PROXY_HTTP_PROXY',
  httpsProxy: 'CLAUDE_PROXY_HTTPS_PROXY',
  noProxy: 'CLAUDE_PROXY_NO_PROXY',
  githubReleasesMirror: null,
  caCert: 'CLAUDE_PROXY_CA_CERT',
  maxConcurrent: 'CLAUDE_PROXY_MAX_CONCURRENT',
  maxConcurrentOpus: 'CLAUDE_PROXY_MAX_CONCURRENT_OPUS',
  maxConcurrentSonnet: 'CLAUDE_PROXY_MAX_CONCURRENT_SONNET',
  maxConcurrentHaiku: 'CLAUDE_PROXY_MAX_CONCURRENT_HAIKU',
  logLevel: 'CLAUDE_PROXY_LOG_LEVEL',
  loopDetection: 'CLAUDE_PROXY_DISABLE_LOOP_DETECTION', // inverted: env "1" = off
  loopMinRepeats: 'CLAUDE_PROXY_LOOP_MIN_REPEATS',
  keepToolResults: 'CLAUDE_PROXY_KEEP_TOOL_RESULTS',
  toolResultMax: 'CLAUDE_PROXY_TOOL_RESULT_MAX',
  compression: 'CLAUDE_PROXY_DISABLE_COMPRESSION', // inverted: env "1" = off
  maxRequests: 'CLAUDE_PROXY_MAX_REQUESTS',
  sessionCache: null,
  sendCutIn: 'CLAUDE_PROXY_DISABLE_SEND_CUT_IN', // inverted: env "1" = queue until the turn ends
}

// Default values
export const DEFAULTS: Record<SettingKey, string> = {
  engineEnablement: '{}',
  httpProxy: '',
  httpsProxy: '',
  noProxy: '',
  githubReleasesMirror: '',
  caCert: '',
  maxConcurrent: '6',
  maxConcurrentOpus: '6',
  maxConcurrentSonnet: '6',
  maxConcurrentHaiku: '6',
  logLevel: 'error',
  loopDetection: '1', // "1" = on
  loopMinRepeats: '4',
  keepToolResults: '25',
  toolResultMax: '50000',
  compression: '1', // "1" = on
  maxRequests: '1000',
  sessionCache: '1', // "1" = on
  sendCutIn: '1', // "1" = a message sent during a turn goes into it at once
}
