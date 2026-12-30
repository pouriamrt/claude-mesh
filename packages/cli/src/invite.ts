import { HANDLE_REGEX } from '@claude-mesh/shared'
import { AdminError, createUser } from '../../peer-agent/src/cli/admin.ts'
import { currentPairing } from './pairing.ts'

const CODE = /^MESH(-[0-9A-Z]{4}){3}$/
export const HANDLE_RULE =
  'A handle uses lowercase letters, digits, _ or -, starts with a letter, and has up to 32 characters.'

/** The code goes after "#", so opening the link in a browser never sends it anywhere. */
export function formatInvite(relayUrl: string, code: string): string {
  return `${new URL(relayUrl).origin}/join#${code}`
}

export function parseInvite(s: string): { relayUrl: string; code: string } {
  const bad = new Error("That doesn't look like an invite. It should look like http://<host>:8443/join#MESH-XXXX-XXXX-XXXX")
  let url: URL
  try { url = new URL(s.trim().replace(/^(['"])(.*)\1$/, '$2')) }
  catch { throw bad }
  const code = url.hash.slice(1)
  if (!/^https?:$/.test(url.protocol) || !CODE.test(code)) throw bad
  return { relayUrl: url.origin, code }
}

export function isLoopback(relayUrl: string): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(relayUrl).hostname)
}

export interface InviteOpts {
  handle: string
  reset: boolean
  yes: boolean
  home: string
  relayUrl: string
  adminToken: string
  fetch?: typeof globalThis.fetch
  confirm: (question: string) => Promise<boolean>
  out: (s: string) => void
}

export async function runInvite(o: InviteOpts): Promise<void> {
  if (!HANDLE_REGEX.test(o.handle)) throw new Error(`"${o.handle}" can't be used as a handle. ${HANDLE_RULE}`)
  if (o.reset) {
    if (currentPairing(o.home)?.handle === o.handle) {
      throw new Error(`Resetting "${o.handle}" would revoke the admin token this machine uses, and nobody could manage the relay.`)
    }
    if (!o.yes && !(await o.confirm(`This disconnects every device "${o.handle}" has paired. Continue?`))) {
      throw new Error('Cancelled. Nothing changed.')
    }
  }

  const user = await createUser({
    relayUrl: o.relayUrl, adminToken: o.adminToken, handle: o.handle, displayName: o.handle,
    tier: 'human', force: o.reset, ...(o.fetch ? { fetch: o.fetch } : {}),
  }).catch((err: unknown) => {
    if (err instanceof AdminError && err.status === 409) {
      throw new Error(`"${o.handle}" already exists. For a new invite: mesh invite ${o.handle} --reset (disconnects their devices)`)
    }
    throw err
  })

  o.out(`Send this to ${o.handle} over a channel you trust:\n`)
  o.out(`  npm install -g claude-mesh`)
  o.out(`  mesh join '${formatInvite(o.relayUrl, user.pair_code)}'\n`)
  o.out('Valid once, for 24 hours.')
  if (isLoopback(o.relayUrl)) {
    o.out('This invite only works on this machine. Restart the relay with mesh up --host <address> so others can reach it.')
  }
}
