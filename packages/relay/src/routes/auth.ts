import { Hono, type Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import { PAIR_CODE_TTL_MS } from '@claude-mesh/shared'
import { ulid } from 'ulid'
import { generateRawToken, hashToken } from '../auth/hash.ts'
import { generatePairCode, parsePairCode } from '../auth/pair-code.ts'
import { clientIp, rateLimit } from '../middleware/rate-limit.ts'
import { logJson } from '../logger.ts'
import { bearerAuth, isTokenActive, type AuthContext } from '../auth/middleware.ts'
import type { Deps } from '../deps.ts'

const PairBody = z.object({
  pair_code: z.string().min(1).max(64),
  device_label: z.string().min(1).max(64),
})

interface PairRow {
  human_id: string
  tier: 'human' | 'admin'
  expires_at: string
  consumed_at: string | null
  team_id: string
  handle: string
  display_name: string
  team_name: string
}

export function authRoute(deps: Deps) {
  const app = new Hono<{ Variables: AuthContext }>()

  const reject = (c: Context, error: string) => {
    logJson('warn', 'pair.failed', { reason: error, ip: clientIp(c) })
    return c.json({ error }, 400)
  }

  app.use('/pair', rateLimit({ windowMs: 60_000, max: 20, key: clientIp }))
  app.post('/pair', async c => {
    const parsed = PairBody.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return reject(c, 'invalid_body')
    if (!parsePairCode(parsed.data.pair_code)) return reject(c, 'invalid_code')

    const codeHash = hashToken(parsed.data.pair_code)
    const row = deps.db.prepare(`
      SELECT p.human_id, p.tier, p.expires_at, p.consumed_at,
             h.team_id, h.handle, h.display_name, t.name AS team_name
      FROM pair_code p
      JOIN human h ON h.id = p.human_id
      JOIN team t ON t.id = h.team_id
      WHERE p.code_hash=?
    `).get(codeHash) as PairRow | undefined
    if (!row) return reject(c, 'invalid_code')
    if (row.consumed_at !== null) return reject(c, 'code_consumed')
    if (new Date(row.expires_at).getTime() < Date.now()) return reject(c, 'code_expired')

    const raw = generateRawToken()
    const tokenId = `tk_${ulid()}`
    const nowIso = deps.now().toISOString()
    const tx = deps.db.transaction(() => {
      deps.db.prepare(
        "INSERT INTO token(id,human_id,token_hash,label,tier,created_at) VALUES (?,?,?,?,?,?)"
      ).run(tokenId, row.human_id, hashToken(raw), parsed.data.device_label, row.tier, nowIso)
      deps.db.prepare("UPDATE pair_code SET consumed_at=? WHERE code_hash=?").run(nowIso, codeHash)
      deps.db.prepare("UPDATE human SET last_active_at=? WHERE id=?").run(nowIso, row.human_id)
      deps.db.prepare(
        "INSERT INTO audit_log(team_id,at,actor_human_id,event,detail_json) VALUES (?,?,?,?,?)"
      ).run(
        row.team_id, nowIso, row.human_id, 'token.pair',
        JSON.stringify({ token_id: tokenId, label: parsed.data.device_label, tier: row.tier })
      )
    })
    tx()

    return c.json({
      token: raw,
      human: { handle: row.handle, display_name: row.display_name },
      team: { id: row.team_id, name: row.team_name },
    })
  })

  // A stolen browser session must not turn into a device, or end the one it came from.
  const device = createMiddleware<{ Variables: AuthContext }>(async (c, next) => {
    if (c.get('token').session) return c.json({ error: 'device_token_required' }, 403)
    await next()
  })
  const auth = bearerAuth(deps.db, { requireTier: 'human' })

  // Only the person themselves: with a code for someone else, an admin could read that person's messages unnoticed.
  app.post('/device-code', auth, device, c => {
    const code = generatePairCode()
    const now = deps.now()
    const { id, handle } = c.get('human')
    const expires_at = new Date(now.getTime() + PAIR_CODE_TTL_MS).toISOString()
    deps.db.prepare("INSERT INTO pair_code(code_hash,human_id,tier,expires_at,created_at) VALUES (?,?,'human',?,?)")
      .run(hashToken(code), id, expires_at, now.toISOString())
    deps.db.prepare("INSERT INTO audit_log(team_id,at,actor_human_id,event,detail_json) VALUES (?,?,?,'user.add_device',?)")
      .run(c.get('team_id'), now.toISOString(), id, JSON.stringify({ handle }))
    return c.json({ handle, pair_code: code, expires_at })
  })

  app.post('/revoke', auth, device, c => {
    const tokenId = c.get('token').id
    const nowIso = deps.now().toISOString()
    deps.db.prepare("UPDATE token SET revoked_at=? WHERE id=?").run(nowIso, tokenId)
    deps.db.prepare('DELETE FROM pair_code WHERE consumed_at IS NULL AND human_id=?').run(c.get('human').id)
    deps.db.prepare(
      "INSERT INTO audit_log(team_id,at,actor_human_id,event,detail_json) VALUES (?,?,?,?,?)"
    ).run(
      c.get('team_id'), nowIso, c.get('human').id, 'token.revoke_self',
      JSON.stringify({ token_id: tokenId })
    )
    deps.fanout.disconnectUnless(id => isTokenActive(deps.db, id))
    return c.json({ ok: true })
  })

  return app
}
