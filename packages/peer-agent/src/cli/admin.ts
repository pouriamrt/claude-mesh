import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { HANDLE_REGEX } from '@claude-mesh/shared'
import { z } from 'zod'
import { argValue } from './args.ts'
import { parseAnswer, printable, relayText } from './relay-answer.ts'
import { readTokenFile, writePrivate } from './token-file.ts'

const adminFile = (home: string, name: string): string => join(home, '.claude-mesh', name)

/**
 * Stores the admin token with the relay it belongs to. Losing one makes its relay unmanageable,
 * so a different token already there is kept; returns where.
 */
export function saveAdminToken(o: { home: string; token: string; relayUrl: string }): string | undefined {
  const path = adminFile(o.home, 'admin-token')
  const old = existsSync(path) ? readFileSync(path, 'utf8') : o.token
  const backup = old.trim() === o.token ? undefined : `${path}.old`
  if (backup) writePrivate(backup, old)
  writePrivate(path, o.token)
  saveAdminRelay(o.home, o.relayUrl)
  return backup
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
export function resolveAdminRelayUrl(args: string[]): string {
  const url = argValue(args, '--relay') ?? readAdminRelay(homedir())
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
    })
  })
  const text = await relayText(res)
  if (res.status !== 201 && res.status !== 200) throw new AdminError(`add-user failed: ${res.status} ${text}`, res.status)
  return parseAnswer(AddUserResponse, text)
}

export async function runAdminAddUser(opts: AddUserOpts): Promise<void> {
  const out = opts.out ?? ((s: string) => process.stdout.write(s + '\n'))
  const r = await createUser(opts)
  const verb = r.reset ? 'Reset' : 'Created'
  out(`OK ${verb} "${r.handle}" (${r.tier})`)
  if (r.reset) out(`  Old tokens revoked, unconsumed paircodes invalidated.`)
  out(`OK Pair code: ${r.pair_code} (expires ${r.expires_at})`)
  out(`  Share with: mesh pair --relay ${opts.relayUrl} ${r.pair_code}`)
}

export async function runAdmin(args: string[]): Promise<void> {
  const [sub, ...rest] = args

  if (sub === 'bootstrap') {
    const file = argValue(rest, '--token-file')
    if (!file || !existsSync(file)) throw new Error('need --token-file <path>')
    const relay = argValue(rest, '--relay') ?? process.env.MESH_RELAY
    if (!relay || !URL.canParse(relay)) throw new Error('need --relay <url>, the address of the relay this token is for')
    const backup = saveAdminToken({ home: homedir(), token: readTokenFile(file), relayUrl: new URL(relay).origin })
    process.stdout.write(`OK Admin token saved to ${adminFile(homedir(), 'admin-token')}\n`)
    if (backup) process.stdout.write(`   The token it replaced is in ${backup}\n`)
    return
  }

  const relayUrl = resolveAdminRelayUrl(rest)
  const adminToken = readAdminToken()
  if (sub === 'add-user') {
    const handle = argValue(rest, '--handle')
    if (!handle) throw new Error('missing --handle <name>')
    const displayName = argValue(rest, '--display-name') ?? handle
    const tier = (argValue(rest, '--tier') ?? 'human') as 'human' | 'admin'
    const force = rest.includes('--force')
    await runAdminAddUser({ relayUrl, adminToken, handle, displayName, tier, force })
    return
  }
  if (sub === 'disable-user') {
    const h = rest[0]
    if (!h) throw new Error('usage: mesh admin disable-user <handle>')
    const res = await fetch(new URL(`/v1/admin/users/${h}`, relayUrl),
      { method: 'DELETE', headers: { authorization: `Bearer ${adminToken}` } })
    if (res.status !== 200) throw new Error(`disable failed: ${res.status}`)
    process.stdout.write(`OK Disabled ${h}\n`)
    return
  }
  if (sub === 'delete-user') {
    const h = rest[0]
    if (!h) throw new Error('usage: mesh admin delete-user <handle>')
    const url = new URL(`/v1/admin/users/${h}`, relayUrl)
    url.searchParams.set('hard', 'true')
    const res = await fetch(url,
      { method: 'DELETE', headers: { authorization: `Bearer ${adminToken}` } })
    if (res.status !== 200) throw new Error(`delete failed: ${res.status} ${await relayText(res)}`)
    process.stdout.write(`OK Deleted ${h} (row, tokens, paircodes). Handle is now free.\n`)
    return
  }
  if (sub === 'purge-inactive') {
    const days = Number(argValue(rest, '--days') ?? '30')
    const res = await fetch(new URL('/v1/admin/purge-inactive', relayUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ days }),
    })
    if (res.status !== 200) throw new Error(`purge failed: ${res.status} ${await relayText(res)}`)
    const r = parseAnswer(z.object({ purged: z.array(z.string().transform(printable)), days: z.number() }), await relayText(res))
    process.stdout.write(
      r.purged.length === 0
        ? `OK No users inactive for ${r.days}+ days.\n`
        : `OK Purged ${r.purged.length} inactive user(s): ${r.purged.join(', ')}\n`
    )
    return
  }
  if (sub === 'revoke-token') {
    const id = rest[0]
    if (!id) throw new Error('usage: mesh admin revoke-token <token_id>')
    const res = await fetch(new URL(`/v1/admin/tokens/${id}`, relayUrl),
      { method: 'DELETE', headers: { authorization: `Bearer ${adminToken}` } })
    if (res.status !== 200) throw new Error(`revoke failed: ${res.status}`)
    process.stdout.write(`OK Revoked ${id}\n`)
    return
  }
  if (sub === 'audit') {
    const since = argValue(rest, '--since') ?? '1970-01-01T00:00:00Z'
    const res = await fetch(new URL(`/v1/admin/audit?since=${encodeURIComponent(since)}`, relayUrl),
      { headers: { authorization: `Bearer ${adminToken}` } })
    process.stdout.write(await relayText(res) + '\n')
    return
  }
  throw new Error('commands: bootstrap, add-user, disable-user, delete-user, purge-inactive, revoke-token, audit')
}
