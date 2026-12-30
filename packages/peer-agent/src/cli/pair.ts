import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigSchema, type MeshConfig } from '../config.ts'

export interface PairOpts {
  relayUrl: string
  pairCode: string
  deviceLabel: string
  home?: string
  fetch?: typeof globalThis.fetch
  out?: (s: string) => void
}

interface PairResponse {
  token: string
  human: { handle: string; display_name: string }
  team: { id: string; name: string }
}

function readPrevious(cfgPath: string): MeshConfig | undefined {
  try { return ConfigSchema.safeParse(JSON.parse(readFileSync(cfgPath, 'utf8'))).data }
  catch { return undefined }
}

export async function runPair(opts: PairOpts): Promise<void> {
  const fetchImpl = opts.fetch ?? globalThis.fetch
  const out = opts.out ?? ((s: string) => process.stdout.write(s + '\n'))
  const home = opts.home ?? process.env.HOME ?? process.env.USERPROFILE ?? '.'

  const res = await fetchImpl(new URL('/v1/auth/pair', opts.relayUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pair_code: opts.pairCode, device_label: opts.deviceLabel })
  })
  const text = await res.text()
  if (res.status !== 200) throw new Error(`pair failed: ${res.status} ${text}`)
  const r = JSON.parse(text) as PairResponse

  const dir = join(home, '.claude-mesh')
  mkdirSync(dir, { recursive: true })
  const tokenPath = join(dir, 'token')
  writeFileSync(tokenPath, r.token, { mode: 0o600 })
  try { chmodSync(tokenPath, 0o600) } catch { /* Windows */ }

  const cfgPath = join(dir, 'config.json')
  const previous = readPrevious(cfgPath)
  const cfg = {
    relay_url: opts.relayUrl,
    token_path: tokenPath,
    self_handle: r.human.handle,
    // Only for the same relay: approvals must never start flowing to a different team.
    permission_relay: previous?.relay_url === opts.relayUrl
      ? previous.permission_relay
      : { enabled: false, routing: 'never_relay' },
    presence: previous?.presence ?? { auto_publish_cwd: true, auto_publish_branch: true, auto_publish_repo: true },
    audit_log: join(dir, 'audit')
  }
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))
  mkdirSync(cfg.audit_log, { recursive: true })

  out(`OK Paired as "${r.human.handle}" on device "${opts.deviceLabel}"`)
  out(`OK Bearer token saved to ${tokenPath} (chmod 600)`)
  out(`OK Config written to ${cfgPath}`)
}
