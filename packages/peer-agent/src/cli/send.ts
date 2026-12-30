import { join } from 'node:path'
import { homedir } from 'node:os'
import { ulid } from 'ulid'
import { relayText } from './relay-answer.ts'
import { resolveRelayUrl } from './relay-url.ts'
import { readTokenFile } from './token-file.ts'

/** What is left once `--relay <url>` and the first `--` are taken out. */
function withoutRelay(args: string[]): string[] {
  const end = args.includes('--') ? args.indexOf('--') : args.length
  const before = args.slice(0, end).filter((a, i, all) => a !== '--relay' && all[i - 1] !== '--relay' && !a.startsWith('--relay='))
  return [...before, ...args.slice(end + 1)]
}

export async function runSend(args: string[]): Promise<void> {
  const relayUrlArgs = args.includes('--') ? args.slice(0, args.indexOf('--')) : args
  const [to, content] = withoutRelay(args)
  if (!to || !content) {
    throw new Error('usage: mesh send <to> <content> [--relay <url>]')
  }
  const relayUrl = resolveRelayUrl(relayUrlArgs)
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
