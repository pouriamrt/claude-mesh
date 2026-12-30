import { join } from 'node:path'
import { homedir } from 'node:os'
import { ulid } from 'ulid'
import { parse } from './args.ts'
import { relayText } from './relay-answer.ts'
import { resolveRelayUrl } from './relay-url.ts'
import { readTokenFile } from './token-file.ts'

const USAGE = 'mesh send <to> <content> [--relay <url>]'

export async function runSend(args: string[]): Promise<void> {
  const { values, positionals: [to, ...words] } = parse(args, { relay: 'string' }, Infinity, USAGE)
  const content = words.join(' ')
  if (!to || !content) throw new Error(`usage: ${USAGE}`)
  const relayUrl = resolveRelayUrl(values.relay)
  const token = readTokenFile(join(homedir(), '.claude-mesh', 'token'))
  const res = await fetch(new URL('/v1/messages', relayUrl), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': ulid().toLowerCase(),
    },
    body: JSON.stringify({ to, kind: 'chat', content }),
  })
  const text = await relayText(res)
  if (res.status !== 201) throw new Error(`send failed: ${res.status} ${text}`)
  process.stdout.write(text + '\n')
}
