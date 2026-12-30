import { z } from 'zod'
import { parseAnswer, relayText } from '../../peer-agent/src/cli/relay-answer.ts'
import { formatInvite, isLoopback, PAIR_CODE } from './invite.ts'
import { requirePairing, REVOKED } from './pairing.ts'

const Answer = z.object({ pair_code: z.string().regex(PAIR_CODE) })

/** An invite for another machine of the person this one belongs to. */
export async function runAddDevice(o: { home: string; out: (s: string) => void; fetch?: typeof globalThis.fetch }): Promise<void> {
  const me = requirePairing(o.home)
  const res = await (o.fetch ?? globalThis.fetch)(new URL('/v1/auth/device-code', me.relayUrl), {
    method: 'POST', headers: { authorization: `Bearer ${me.token}` },
  })
  if (res.status === 404) throw new Error('This relay runs an older version that allows one device per person. Its host can update it.')
  if (res.status === 401) throw new Error(REVOKED)
  const text = await relayText(res)
  if (res.status !== 200) throw new Error(`The relay refused: ${res.status} ${text}`)
  o.out(`Run this on your other machine. This one stays connected.\n`)
  o.out('  npm install -g @pouria1206/claude-mesh')
  o.out(`  mesh join '${formatInvite(me.relayUrl, parseAnswer(Answer, text).pair_code)}'\n`)
  o.out(`Valid once, for 24 hours. Whoever uses it becomes "${me.handle}", so keep it to yourself.`)
  if (isLoopback(me.relayUrl)) o.out('The relay only listens on this machine. Restart it with mesh up --host <address> first.')
}
