import { HANDLE_REGEX } from '@claude-mesh/shared'
import { AdminError, assertResetKeepsAdmin, createUser } from '../../peer-agent/src/cli/admin.ts'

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
  // The address is printed inside commands that people paste.
  if (!/^https?:$/.test(url.protocol) || !/^[\w.:[\]-]+$/.test(url.hostname) || !CODE.test(code)) throw bad
  return { relayUrl: url.origin, code }
}

export function isLoopback(relayUrl: string): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(relayUrl).hostname)
}

export interface InviteOpts {
  handle: string
  reset: boolean
  /** For someone already on the team; keeps the devices they have. */
  addDevice?: boolean
  yes: boolean
  relayUrl: string
  adminToken: string
  fetch?: typeof globalThis.fetch
  confirm: (question: string) => Promise<boolean>
  out: (s: string) => void
}

export async function runInvite(o: InviteOpts): Promise<void> {
  if (!HANDLE_REGEX.test(o.handle)) throw new Error(`"${o.handle}" can't be used as a handle. ${HANDLE_RULE}`)
  const via = { relayUrl: o.relayUrl, adminToken: o.adminToken, ...(o.fetch ? { fetch: o.fetch } : {}) }
  if (o.reset) {
    await assertResetKeepsAdmin({ ...via, handle: o.handle })
    if (!o.yes && !(await o.confirm(`This disconnects every device "${o.handle}" has paired. Continue?`))) {
      throw new Error('Cancelled. Nothing changed.')
    }
  }

  const user = await createUser({
    ...via, handle: o.handle, displayName: o.handle, tier: 'human', force: o.reset, addDevice: o.addDevice ?? false,
  }).catch((err: unknown) => {
    if (err instanceof AdminError && err.status === 409) {
      if (o.addDevice) throw new Error('This relay runs an older version that allows one device per person. Update the relay first.')
      throw new Error(`"${o.handle}" already exists.\n  For another device of theirs:  mesh invite ${o.handle} --add-device\n  To replace what they have:     mesh invite ${o.handle} --reset (disconnects their devices)`)
    }
    if (err instanceof AdminError && err.status === 404 && o.addDevice) {
      throw new Error(`"${o.handle}" isn't on the team. To invite them: mesh invite ${o.handle}`)
    }
    throw err
  })

  o.out(o.addDevice
    ? `Run this on ${o.handle}'s other machine. The devices already connected keep working.\n`
    : `Send this to ${o.handle} over a channel you trust:\n`)
  o.out(`  npm install -g claude-mesh`)
  o.out(`  mesh join '${formatInvite(o.relayUrl, user.pair_code)}'${o.reset ? ' --force' : ''}\n`)
  o.out('Valid once, for 24 hours.')
  if (isLoopback(o.relayUrl)) {
    o.out('This invite only works on this machine. Restart the relay with mesh up --host <address> so others can reach it.')
  }
}
