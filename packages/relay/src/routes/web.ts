import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { isValidMessageId } from '@claude-mesh/shared'
import { generateRawToken, hashToken } from '../auth/hash.ts'
import { bearerAuth, type AuthContext } from '../auth/middleware.ts'
import { History } from '../messages/history.ts'
import { clientIp, rateLimit } from '../middleware/rate-limit.ts'
import { listPeers } from './peers.ts'
import type { Deps } from '../deps.ts'

const LIFETIME_MS = { login: 2 * 60_000, session: 24 * 60 * 60_000 }

const SessionBody = z.object({ code: z.string().min(1).max(64) })

/** The dashboard's own endpoints. Nothing here marks a message delivered or makes anyone look online. */
export function webRoute(deps: Deps) {
  const app = new Hono<{ Variables: AuthContext }>()
  const auth = bearerAuth(deps.db, { requireTier: 'human' })

  const issue = (kind: 'login' | 'session', tokenId: string): { secret: string; expires_at: string } => {
    const secret = generateRawToken()
    const now = deps.now()
    const expires_at = new Date(now.getTime() + LIFETIME_MS[kind]).toISOString()
    deps.db.prepare('DELETE FROM web_session WHERE expires_at <= ?').run(now.toISOString())
    deps.db.prepare('INSERT INTO web_session(secret_hash,token_id,kind,expires_at) VALUES (?,?,?,?)')
      .run(hashToken(secret), tokenId, kind, expires_at)
    return { secret, expires_at }
  }

  app.post('/login', auth, c => {
    // Otherwise a stolen session could renew itself forever.
    if (c.get('token').session) return c.json({ error: 'device_token_required' }, 403)
    const { secret, expires_at } = issue('login', c.get('token').id)
    return c.json({ code: secret, expires_at, handle: c.get('human').handle })
  })

  app.post('/session', rateLimit({ windowMs: 60_000, max: 20, key: clientIp }), async c => {
    const parsed = SessionBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid_code' }, 400)
    const used = deps.db.prepare(`
      DELETE FROM web_session WHERE secret_hash=? AND kind='login' AND expires_at > ?
        AND token_id IN (SELECT id FROM token WHERE revoked_at IS NULL)
      RETURNING token_id
    `).get(hashToken(parsed.data.code), deps.now().toISOString()) as { token_id: string } | undefined
    if (!used) return c.json({ error: 'invalid_code' }, 400)
    const { secret, expires_at } = issue('session', used.token_id)
    const { handle } = deps.db.prepare('SELECT h.handle FROM token t JOIN human h ON h.id=t.human_id WHERE t.id=?').get(used.token_id) as { handle: string }
    return c.json({ token: secret, expires_at, handle })
  })

  app.delete('/session', auth, c => {
    const raw = c.req.header('authorization')!.slice('Bearer '.length)
    deps.db.prepare("DELETE FROM web_session WHERE secret_hash=? AND kind='session'").run(hashToken(raw))
    return c.json({ ok: true })
  })

  const history = new History(deps.db)
  const reader = (c: Context<{ Variables: AuthContext }>) =>
    ({ team_id: c.get('team_id'), human_id: c.get('human').id, handle: c.get('human').handle })

  app.get('/state', auth, c => {
    const since = c.req.query('since')
    if (since !== undefined && !isValidMessageId(since)) return c.json({ error: 'invalid_since' }, 400)
    const me = reader(c)
    const { name } = deps.db.prepare('SELECT name FROM team WHERE id=?').get(me.team_id) as { name: string }
    return c.json({
      me: { handle: me.handle, display_name: c.get('human').display_name, admin: c.get('token').tier === 'admin' },
      team: { name },
      peers: listPeers(deps, me.team_id),
      messages: since === undefined ? history.latest(me) : history.since(me, since),
      waiting: history.waiting(me),
      requests: history.requests(me, deps.now()),
    })
  })

  app.get('/messages', auth, c => {
    const { with: peer, before } = c.req.query()
    if (!peer || !before || !isValidMessageId(before)) return c.json({ error: 'invalid_query' }, 400)
    return c.json({ messages: history.before(reader(c), peer, before) })
  })

  return app
}
