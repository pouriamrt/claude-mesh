import { join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { parse } from './args.ts'
import { parseAnswer, printable, relayText } from './relay-answer.ts'
import { resolveRelayUrl } from './relay-url.ts'
import { readTokenFile } from './token-file.ts'

export interface RespondOpts {
  relayUrl: string
  token: string
  requestId: string
  verdict: 'allow' | 'deny'
  reason?: string
  fetch?: typeof globalThis.fetch
}

const RespondResponse = z.object({ ok: z.boolean(), verdict_id: z.string().transform(printable) })

const USAGE = 'mesh respond <request_id> allow|yes|deny|no [--reason "..."] [--relay <url>]'

export async function callRespond(opts: RespondOpts): Promise<z.infer<typeof RespondResponse>> {
  const fetchImpl = opts.fetch ?? globalThis.fetch
  const body: Record<string, string> = {
    request_id: opts.requestId,
    verdict: opts.verdict,
  }
  if (opts.reason !== undefined) body.reason = opts.reason
  const res = await fetchImpl(new URL('/v1/permission/respond', opts.relayUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  const text = await relayText(res)
  if (res.status !== 200) throw new Error(`respond failed: ${res.status} ${text}`)
  return parseAnswer(RespondResponse, text)
}

export async function runRespond(args: string[]): Promise<void> {
  const { values: { reason, relay }, positionals: [requestId, verdictRaw] } = parse(args, { reason: 'string', relay: 'string' }, 2, USAGE)
  if (!requestId || !verdictRaw || !['allow', 'yes', 'deny', 'no'].includes(verdictRaw)) {
    throw new Error(`usage: ${USAGE}`)
  }
  const verdict: 'allow' | 'deny' = (verdictRaw === 'yes' || verdictRaw === 'allow') ? 'allow' : 'deny'
  const relayUrl = resolveRelayUrl(relay)
  const token = readTokenFile(join(homedir(), '.claude-mesh', 'token'))
  const opts: RespondOpts = { relayUrl, token, requestId, verdict }
  if (reason !== undefined) opts.reason = reason
  const r = await callRespond(opts)
  process.stdout.write(`OK ${verdict} sent (verdict_id=${r.verdict_id})\n`)
}
