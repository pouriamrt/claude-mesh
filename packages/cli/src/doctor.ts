import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { assertTokenNotInRepo, loadConfig, loadToken, type MeshConfig } from '../../peer-agent/src/config.ts'
import { meshDir } from './pairing.ts'
import { addCommandText, readRegistration, removeCommandText, type Run } from './register.ts'

export interface CheckResult { name: string; status: 'ok' | 'fail' | 'note'; detail: string; fix?: string }

export interface DoctorOpts {
  home: string
  env: NodeJS.ProcessEnv
  nodeVersion: string
  agent: string
  run: Run
  fetch?: typeof globalThis.fetch
}

const MIN_NODE_MAJOR = 22
const MIN_CLAUDE = [2, 1, 81] // first version with permission relay
export const INSTALL_CLAUDE = 'Install Claude Code: https://code.claude.com/docs/en/setup'
const TIMEOUT_MS = 5_000

function isOlder(version: number[], min: number[]): boolean {
  for (const [i, m] of min.entries()) {
    const v = version[i] ?? 0
    if (v !== m) return v < m
  }
  return false
}

function checkNode(version: string): CheckResult {
  const ok = Number(version.split('.')[0]) >= MIN_NODE_MAJOR
  return { name: 'Node', status: ok ? 'ok' : 'fail', detail: version, ...(ok ? {} : { fix: 'Install Node 22 or newer' }) }
}

async function checkClaude(run: Run): Promise<CheckResult> {
  const name = 'Claude Code'
  const r = await run('claude', ['--version'])
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(r.output)
  if (r.code !== 0 || !m) return { name, status: 'fail', detail: 'not found', fix: INSTALL_CLAUDE }
  if (isOlder(m.slice(1).map(Number), MIN_CLAUDE)) {
    return { name, status: 'fail', detail: `${m[0]} is too old, ${MIN_CLAUDE.join('.')} is needed`, fix: 'claude update' }
  }
  return { name, status: 'ok', detail: m[0] }
}

function checkPairing(home: string): { result: CheckResult; pairing?: { cfg: MeshConfig; token: string } } {
  const name = 'Pairing'
  let cfg: MeshConfig
  let token: string
  try {
    cfg = loadConfig(join(meshDir(home), 'config.json'))
    token = loadToken(cfg.token_path)
  } catch {
    return { result: { name, status: 'fail', detail: 'this machine is not paired, or its files are damaged', fix: "mesh join '<invite>'" } }
  }
  try { assertTokenNotInRepo(cfg.token_path) }
  catch (err) { return { result: { name, status: 'fail', detail: (err as Error).message, fix: 'Keep your home folder out of git, or remove that repository\'s remote' } } }
  return { result: { name, status: 'ok', detail: `"${cfg.self_handle}" on ${cfg.relay_url}` }, pairing: { cfg, token } }
}

async function checkRelay(cfg: MeshConfig, token: string, fetchImpl: typeof fetch): Promise<CheckResult[]> {
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetchImpl(new URL(path, cfg.relay_url), { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })

  const health = await get('/health').catch(() => null)
  if (!health?.ok) {
    return [{
      name: 'Relay', status: 'fail', detail: `can't reach ${cfg.relay_url}`,
      fix: 'Check that "mesh up" is running on the host and that you are on the same network',
    }]
  }
  const relay: CheckResult = { name: 'Relay', status: 'ok', detail: cfg.relay_url }

  const res = await get('/v1/peers', { authorization: `Bearer ${token}` }).catch(() => null)
  if (res?.status === 401) {
    return [relay, {
      name: 'Token', status: 'fail', detail: 'the relay no longer accepts this machine',
      fix: `On the host: mesh invite ${cfg.self_handle} --reset\nThen here:   mesh join '<invite>' --force`,
    }]
  }
  if (!res?.ok) return [relay, { name: 'Token', status: 'fail', detail: `the relay answered ${res?.status ?? 'nothing'}`, fix: 'Check the relay\'s output on the host' }]

  const peers = await res.json() as Array<{ handle: string; online: boolean }>
  const online = peers.some(p => p.handle === cfg.self_handle && p.online)
  return [relay, { name: 'Token', status: 'ok', detail: 'accepted' }, online
    ? { name: 'Session', status: 'ok', detail: 'connected' }
    : { name: 'Session', status: 'note', detail: 'no Claude Code session is connected', fix: 'mesh claude' }]
}

function checkRegistration(o: DoctorOpts): CheckResult {
  const name = 'Registered'
  const r = readRegistration(o)
  if (r.state === 'unreadable') {
    return { name, status: 'fail', detail: `${r.path} is not valid JSON`, fix: 'Repair that file, then run mesh doctor again' }
  }
  if (r.state === 'missing') {
    return { name, status: 'fail', detail: 'Claude Code does not know about claude-mesh', fix: addCommandText(o.agent) }
  }
  const stale = r.args.at(-1) !== o.agent ? r.args.at(-1) : existsSync(r.command) ? undefined : r.command
  if (stale !== undefined || r.args.length === 0) {
    return { name, status: 'fail', detail: `points to an old location: ${stale}`, fix: `${removeCommandText}\n${addCommandText(o.agent)}` }
  }
  return { name, status: 'ok', detail: 'with Claude Code' }
}

export async function runChecks(o: DoctorOpts): Promise<CheckResult[]> {
  const { result, pairing } = checkPairing(o.home)
  const [claude, relay] = await Promise.all([
    checkClaude(o.run),
    pairing ? checkRelay(pairing.cfg, pairing.token, o.fetch ?? globalThis.fetch) : [],
  ])
  const session = relay.filter(r => r.name === 'Session')
  return [
    checkNode(o.nodeVersion), claude, result,
    ...relay.filter(r => r.name !== 'Session'), checkRegistration(o), ...session,
  ]
}

const MARK = { ok: '✓', fail: '✗', note: '•' }

export async function runDoctor(o: DoctorOpts & { out: (s: string) => void }): Promise<boolean> {
  const results = await runChecks(o)
  for (const r of results) {
    o.out(`${MARK[r.status]} ${r.name.padEnd(12)} ${r.detail}`)
    if (r.fix) o.out(r.fix.split('\n').map(l => `    → ${l}`).join('\n'))
  }
  o.out('Doctor can\'t tell whether a running session was started with the channels flag. Use "mesh claude" to be sure.')
  return results.every(r => r.status !== 'fail')
}
