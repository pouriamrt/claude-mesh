import spawn from 'cross-spawn'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SERVER_NAME = 'claude-mesh-peers'

/** `code` is null when the command isn't installed. */
export type Run = (cmd: string, args: string[]) => Promise<{ code: number | null; output: string }>

/**
 * Windows also looks in the current folder, before PATH, and that may be a cloned repository with its own
 * claude.cmd. So there, find the full path ourselves; null when it isn't installed.
 */
export function findCommand(
  cmd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, isFile: (path: string) => boolean = existsSync,
): string | null {
  if (platform !== 'win32' || win32.isAbsolute(cmd)) return cmd
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? ''
  const folders = path.split(';').map(f => f.replace(/^"(.*)"$/, '$1')).filter(f => win32.isAbsolute(f))
  const candidates = folders.flatMap(f => ['.com', '.exe', '.bat', '.cmd'].map(ext => win32.join(f, cmd + ext)))
  return candidates.find(isFile) ?? null
}

export const runCommand: Run = (cmd, args) => new Promise((resolve, reject) => {
  const found = findCommand(cmd)
  if (found === null) return resolve({ code: null, output: '' })
  const child = spawn(found, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout?.on('data', d => { output += String(d) })
  child.stderr?.on('data', d => { output += String(d) })
  child.once('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') resolve({ code: null, output: '' })
    else reject(err)
  })
  child.once('close', code => resolve({ code: code ?? 1, output: output.trim() }))
})

/** The bundled agent sits next to the bundled CLI. */
export function agentPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'agent.js')
}

export function addArgs(agent: string): string[] {
  return ['mcp', 'add', '--scope', 'user', SERVER_NAME, '--', process.execPath, agent]
}

const REMOVE_ARGS = ['mcp', 'remove', '--scope', 'user', SERVER_NAME]

function quote(arg: string): string {
  if (/^[\w@%+=:,./\\-]+$/.test(arg) && !(process.platform !== 'win32' && arg.includes('\\'))) return arg
  return process.platform === 'win32' ? `"${arg}"` : `'${arg.replaceAll("'", `'\\''`)}'`
}

export function addCommandText(agent: string): string {
  return ['claude', ...addArgs(agent)].map(quote).join(' ')
}

export const removeCommandText = ['claude', ...REMOVE_ARGS].join(' ')

export type RegisterResult = { ok: true } | { ok: false; reason: string; command: string }

export async function registerMcp(o: { agent: string; run: Run }): Promise<RegisterResult> {
  const add = () => o.run('claude', addArgs(o.agent))
  let r = await add()
  if (r.code !== 0 && r.output.includes('already exists')) {
    await o.run('claude', REMOVE_ARGS)
    r = await add()
  }
  if (r.code === 0) return { ok: true }
  const reason = r.code === null ? 'Claude Code is not installed, or `claude` is not on your PATH.' : r.output
  return { ok: false, reason, command: addCommandText(o.agent) }
}

export type Registration =
  | { state: 'found'; command: string; args: string[] }
  | { state: 'missing' }
  | { state: 'unreadable'; path: string }

/** Reads the config file: `claude mcp get` would start the agent just to answer. */
export function readRegistration(o: { home: string; env: NodeJS.ProcessEnv }): Registration {
  const path = join(o.env.CLAUDE_CONFIG_DIR || o.home, '.claude.json')
  if (!existsSync(path)) return { state: 'missing' }
  let entry: { command?: unknown; args?: unknown } | undefined
  try {
    const json = JSON.parse(readFileSync(path, 'utf8')) as { mcpServers?: Record<string, typeof entry> } | null
    entry = json?.mcpServers?.[SERVER_NAME]
  } catch {
    return { state: 'unreadable', path }
  }
  if (typeof entry?.command !== 'string') return { state: 'missing' }
  return { state: 'found', command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [] }
}
