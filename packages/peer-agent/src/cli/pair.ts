import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HANDLE_REGEX } from '@claude-mesh/shared'
import { z } from 'zod'
import { ConfigSchema, type MeshConfig } from '../config.ts'
import { parseAnswer, relayText } from './relay-answer.ts'
import { writePrivate } from './token-file.ts'

export interface PairOpts {
  relayUrl: string
  pairCode: string
  deviceLabel: string
  home?: string
  fetch?: typeof globalThis.fetch
  out?: (s: string) => void
}

const PairResponse = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  human: z.object({ handle: z.string().regex(HANDLE_REGEX) }),
  team: z.object({ id: z.string().min(1).max(64) }),
})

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
  const text = await relayText(res)
  if (res.status !== 200) throw new Error(`pair failed: ${res.status} ${text}`)
  const r = parseAnswer(PairResponse, text)

  const dir = join(home, '.claude-mesh')
  const tokenPath = join(dir, 'token')
  writePrivate(tokenPath, r.token)

  const cfgPath = join(dir, 'config.json')
  const previous = readPrevious(cfgPath)
  const cfg = {
    relay_url: opts.relayUrl,
    token_path: tokenPath,
    self_handle: r.human.handle,
    team_id: r.team.id,
    // Only for the same team: approvals must never start flowing to a different one.
    // The address alone doesn't tell: 192.168.1.10 is someone else on another network.
    permission_relay: previous?.relay_url === opts.relayUrl && previous.team_id === r.team.id
      ? previous.permission_relay
      : { enabled: false, routing: 'never_relay' },
    presence: previous?.presence ?? { auto_publish_cwd: true, auto_publish_branch: true, auto_publish_repo: true },
    audit_log: join(dir, 'audit')
  }
  writePrivate(cfgPath, JSON.stringify(cfg, null, 2))
  mkdirSync(cfg.audit_log, { recursive: true })

  out(`OK Paired as "${r.human.handle}" on device "${opts.deviceLabel}"`)
  out(`OK Bearer token saved to ${tokenPath} (chmod 600)`)
  out(`OK Config written to ${cfgPath}`)
}
