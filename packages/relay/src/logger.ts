export type LogFields = Record<string, string | number | boolean | null>

const BLOCKED_KEYS = new Set(['content', 'token', 'raw_body', 'authorization'])

export type LogLevel = 'info' | 'warn' | 'error'

const RANK: Record<LogLevel, number> = { info: 0, warn: 1, error: 2 }
let minLevel: LogLevel = 'info'

/** `mesh up` raises this so request logs don't bury what it prints for people. */
export function setLogLevel(min: LogLevel): void { minLevel = min }

export function logJson(level: LogLevel, event: string, fields: LogFields = {}): void {
  if (RANK[level] < RANK[minLevel]) return
  const safe: LogFields = {}
  for (const [k, v] of Object.entries(fields)) {
    if (BLOCKED_KEYS.has(k)) continue
    safe[k] = v
  }
  process.stdout.write(JSON.stringify({ level, event, at: new Date().toISOString(), ...safe }) + '\n')
}
