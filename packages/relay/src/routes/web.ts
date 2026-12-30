import { Hono } from 'hono'
import { z } from 'zod'
import { generateRawToken, hashToken } from '../auth/hash.ts'
import { bearerAuth, type AuthContext } from '../auth/middleware.ts'
import { clientIp, rateLimit } from '../middleware/rate-limit.ts'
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
    return c.json({ code: secret, expires_at })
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
    return c.json({ token: secret, expires_at })
  })

  app.delete('/session', auth, c => {
    const raw = c.req.header('authorization')!.slice('Bearer '.length)
    deps.db.prepare("DELETE FROM web_session WHERE secret_hash=? AND kind='session'").run(hashToken(raw))
    return c.json({ ok: true })
  })

  return app
}
