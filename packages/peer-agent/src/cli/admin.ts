import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { HANDLE_REGEX } from '@claude-mesh/shared'
import { z } from 'zod'
import { parse } from './args.ts'
import { parseAnswer, printable, relayText } from './relay-answer.ts'
import { readTokenFile, writePrivate } from './token-file.ts'

const adminFile = (home: string, name: string): string => join(home, '.claude-mesh', name)

/**
 * Stores the admin token with the relay it belongs to. Losing one makes its relay unmanageable,
 * so a different token already there is kept; returns where.
 */
export function saveAdminToken(o: { home: string; token: string; relayUrl: string }): string | undefined {
  const path = adminFile(o.home, 'admin-token')
  const backup = existsSync(path) && !holds(path, o.token) ? unusedName(`${path}.old`) : undefined
  if (backup) {
    writePrivate(backup, readFileSync(path))
    const relay = readAdminRelay(o.home)
    if (relay) writePrivate(`${backup}.relay`, relay)
  }
  // First, so an interruption leaves a token without a relay, never one with the wrong relay.
  rmSync(adminFile(o.home, 'admin-relay'), { force: true })
  writePrivate(path, o.token)
  saveAdminRelay(o.home, o.relayUrl)
  return backup
}

function holds(path: string, token: string): boolean {
  try { return readTokenFile(path) === token } catch { return false }
}

function unusedName(path: string): string {
  let name = path
  for (let n = 2; existsSync(name); n++) name = `${path}.${n}`
  return name
}

export function saveAdminRelay(home: string, relayUrl: string): void {
  writePrivate(adminFile(home, 'admin-relay'), relayUrl)
}

export function readAdminRelay(home: string): string | undefined {
  const path = adminFile(home, 'admin-relay')
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined
}

/**
 * Never falls back to MESH_RELAY or the pairing: this machine may have joined another team since,
 * and that team's relay must not receive this token.
 */
export function resolveAdminRelayUrl(given?: string): string {
  const url = given ?? readAdminRelay(homedir())
  if (url) return url
  throw new Error(
    'This machine has an admin token, but not the address of the relay it is for. Save it once with:\n' +
    `  mesh admin bootstrap --token-file ${adminFile(homedir(), 'admin-token')} --relay <url>`
  )
}

export function readAdminToken(): string {
  const p = adminFile(homedir(), 'admin-token')
  if (!existsSync(p)) throw new Error(`admin token not found at ${p}. Run "mesh admin bootstrap --token-file <path> --relay <url>" first.`)
  return readTokenFile(p)
}

export interface AddUserOpts {
  relayUrl: string
  adminToken: string
  handle: string
  displayName: string
  tier: 'human' | 'admin'
  force?: boolean
  /** Another device for someone already on the team. Relays before 0.2.0 ignore this. */
  addDevice?: boolean
  fetch?: typeof globalThis.fetch
  out?: (s: string) => void
}

// Checked strictly: the code goes into a command that people paste into a shell.
const AddUserResponse = z.object({
  handle: z.string().regex(HANDLE_REGEX),
  display_name: z.string().transform(printable),
  tier: z.enum(['human', 'admin']),
  pair_code: z.string().regex(/^MESH(-[0-9A-Z]{4}){3}$/),
  expires_at: z.string().transform(printable),
  reset: z.boolean().optional(),
})
export type AddUserResponse = z.infer<typeof AddUserResponse>

const TokenRows = z.array(z.object({
  handle: z.string(),
  tier: z.string(),
  revoked_at: z.string().nullable(),
  /** The token making the request. Relays before 0.2.0 don't say. */
  current: z.boolean().optional(),
}))

export async function listTokens(opts: { relayUrl: string; adminToken: string; fetch?: typeof globalThis.fetch }): Promise<z.infer<typeof TokenRows>> {
  const res = await (opts.fetch ?? globalThis.fetch)(new URL('/v1/admin/tokens', opts.relayUrl),
    { headers: { authorization: `Bearer ${opts.adminToken}` } })
  const text = await relayText(res)
  if (res.status !== 200) throw new AdminError(`tokens failed: ${res.status} ${text}`, res.status)
  return parseAnswer(TokenRows, text)
}

/** Relays before 0.2.0 revoke even the token that asks for the reset, which may be the only admin token. */
export async function assertResetKeepsAdmin(opts: { relayUrl: string; adminToken: string; handle: string; fetch?: typeof globalThis.fetch }): Promise<void> {
  const tokens = await listTokens(opts)
  const holdsAdmin = tokens.some(t => t.handle === opts.handle && t.tier === 'admin' && t.revoked_at === null)
  if (holdsAdmin && !tokens.some(t => t.current)) {
    throw new Error(`On this version of the relay, resetting "${opts.handle}" would revoke the admin token, and nobody could manage the relay. Update the relay first.`)
  }
}

export class AdminError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function createUser(opts: Omit<AddUserOpts, 'out'>): Promise<AddUserResponse> {
  const fetchImpl = opts.fetch ?? globalThis.fetch
  const res = await fetchImpl(new URL('/v1/admin/users', opts.relayUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      handle: opts.handle, display_name: opts.displayName, tier: opts.tier,
      force: opts.force ?? false,
      ...(opts.addDevice ? { add_device: true } : {}),
    })
  })
  const text = await relayText(res)
  if (res.status !== 201 && res.status !== 200) throw new AdminError(`add-user failed: ${res.status} ${text}`, res.status)
  return parseAnswer(AddUserResponse, text)
}

export async function runAdminAddUser(opts: AddUserOpts): Promise<void> {
  const out = opts.out ?? ((s: string) => process.stdout.write(s + '\n'))
  if (opts.force) await assertResetKeepsAdmin(opts)
  const r = await createUser(opts)
  const verb = r.reset ? 'Reset' : 'Created'
  out(`OK ${verb} "${r.handle}" (${r.tier})`)
  if (r.reset) out(`  Old tokens revoked, unconsumed paircodes invalidated.`)
  out(`OK Pair code: ${r.pair_code} (expires ${r.expires_at})`)
  out(`  Share with: mesh pair --relay ${opts.relayUrl} ${r.pair_code}`)
}

const SUBCOMMANDS: Record<string, { usage: string; run: (args: string[], usage: string) => Promise<void> }> = {
  bootstrap: { usage: 'bootstrap --token-file <path> --relay <url>', run: bootstrap },
  'add-user': { usage: 'add-user --handle <name> [--display-name <name>] [--tier human|admin] [--force] [--relay <url>]', run: addUser },
  'disable-user': { usage: 'disable-user <handle> [--relay <url>]', run: disableUser },
  'delete-user': { usage: 'delete-user <handle> [--relay <url>]', run: deleteUser },
  'purge-inactive': { usage: 'purge-inactive [--days <n>] [--relay <url>]', run: purgeInactive },
  'revoke-token': { usage: 'revoke-token <token_id> [--relay <url>]', run: revokeToken },
  audit: { usage: 'audit [--since <date>] [--relay <url>]', run: audit },
}

export async function runAdmin(args: string[]): Promise<void> {
  const [sub = '', ...rest] = args
  const command = Object.hasOwn(SUBCOMMANDS, sub) ? SUBCOMMANDS[sub] : undefined
  if (!command) throw new Error(`commands: ${Object.keys(SUBCOMMANDS).join(', ')}`)
  await command.run(rest, `mesh admin ${command.usage}`)
}

const print = (s: string): void => { process.stdout.write(s + '\n') }

async function request(relay: string | undefined, path: string, init: { method?: string; body?: unknown } = {}): Promise<string> {
  const res = await fetch(new URL(path, resolveAdminRelayUrl(relay)), {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${readAdminToken()}`, 'content-type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const text = await relayText(res)
  if (res.status !== 200) throw new AdminError(`The relay refused: ${res.status} ${text}`, res.status)
  return text
}

async function bootstrap(args: string[], usage: string): Promise<void> {
  const { values: { 'token-file': file, relay } } = parse(args, { 'token-file': 'string', relay: 'string' }, 0, usage)
  if (!file || !existsSync(file)) throw new Error('need --token-file <path>')
  // MESH_RELAY may name a team this machine only joined, so it is not a default here.
  if (!relay || !URL.canParse(relay)) throw new Error('need --relay <url>, the address of the relay this token is for')
  const relayUrl = new URL(relay).origin
  const backup = saveAdminToken({ home: homedir(), token: readTokenFile(file), relayUrl })
  print(`OK Admin token for ${relayUrl} saved to ${adminFile(homedir(), 'admin-token')}`)
  if (backup) print(`   The token it replaced is in ${backup}`)
}

async function addUser(args: string[], usage: string): Promise<void> {
  const { values: v } = parse(args, { handle: 'string', 'display-name': 'string', tier: 'string', force: 'boolean', relay: 'string' }, 0, usage)
  if (!v.handle) throw new Error(`missing --handle <name>\nusage: ${usage}`)
  const tier = v.tier ?? 'human'
  if (tier !== 'human' && tier !== 'admin') throw new Error(`--tier must be human or admin, not "${tier}"`)
  await runAdminAddUser({
    relayUrl: resolveAdminRelayUrl(v.relay), adminToken: readAdminToken(),
    handle: v.handle, displayName: v['display-name'] ?? v.handle, tier, force: v.force ?? false,
  })
}

function oneArgument(args: string[], usage: string): { value: string; relay: string | undefined } {
  const { values: { relay }, positionals: [value] } = parse(args, { relay: 'string' }, 1, usage)
  if (!value) throw new Error(`usage: ${usage}`)
  return { value, relay }
}

async function disableUser(args: string[], usage: string): Promise<void> {
  const { value: handle, relay } = oneArgument(args, usage)
  await request(relay, `/v1/admin/users/${encodeURIComponent(handle)}`, { method: 'DELETE' })
  print(`OK Disabled ${handle}`)
}

async function deleteUser(args: string[], usage: string): Promise<void> {
  const { value: handle, relay } = oneArgument(args, usage)
  await request(relay, `/v1/admin/users/${encodeURIComponent(handle)}?hard=true`, { method: 'DELETE' })
  print(`OK Deleted ${handle} (row, tokens, paircodes). Handle is now free.`)
}

const Purged = z.object({ purged: z.array(z.string().transform(printable)), days: z.number() })

async function purgeInactive(args: string[], usage: string): Promise<void> {
  const { values: v } = parse(args, { days: 'string', relay: 'string' }, 0, usage)
  const days = Number(v.days ?? 30)
  if (!Number.isInteger(days) || days < 1) throw new Error('--days must be a whole number, 1 or more')
  const r = parseAnswer(Purged, await request(v.relay, '/v1/admin/purge-inactive', { method: 'POST', body: { days } }))
  print(r.purged.length === 0
    ? `OK No users inactive for ${r.days}+ days.`
    : `OK Purged ${r.purged.length} inactive user(s): ${r.purged.join(', ')}`)
}

async function revokeToken(args: string[], usage: string): Promise<void> {
  const { value: id, relay } = oneArgument(args, usage)
  await request(relay, `/v1/admin/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' })
  print(`OK Revoked ${id}`)
}

async function audit(args: string[], usage: string): Promise<void> {
  const { values: v } = parse(args, { since: 'string', relay: 'string' }, 0, usage)
  print(await request(v.relay, `/v1/admin/audit${v.since === undefined ? '' : `?since=${encodeURIComponent(v.since)}`}`))
}
