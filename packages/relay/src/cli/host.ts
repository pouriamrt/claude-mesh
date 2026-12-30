import { ulid } from 'ulid'
import { PAIR_CODE_TTL_MS } from '@claude-mesh/shared'
import { generateRawToken, hashToken } from '../auth/hash.ts'
import { generatePairCode } from '../auth/pair-code.ts'
import type { Db } from '../db/db.ts'

// For the machine that holds the database. No token is needed here: whoever can write the file already controls the relay.

/** The person who created the team. */
function hostId(db: Db): string {
  const row = db.prepare("SELECT human_id FROM token WHERE tier='admin' ORDER BY created_at LIMIT 1").get() as { human_id: string } | undefined
  if (!row) throw new Error('This relay has no admin. Restore its data folder from a backup.')
  return row.human_id
}

function audit(db: Db, humanId: string, event: string, now: string): void {
  db.prepare(`
    INSERT INTO audit_log(team_id,at,actor_human_id,event,detail_json)
    SELECT team_id, ?, id, ?, '{}' FROM human WHERE id=?
  `).run(now, event, humanId)
}

export function isAdminToken(db: Db, raw: string): boolean {
  return db.prepare("SELECT 1 FROM token WHERE token_hash=? AND tier='admin' AND revoked_at IS NULL").get(hashToken(raw)) !== undefined
}

export function issueAdminToken(db: Db): string {
  const raw = generateRawToken()
  const now = new Date().toISOString()
  const id = hostId(db)
  db.transaction(() => {
    db.prepare('INSERT INTO token(id,human_id,token_hash,label,tier,created_at) VALUES (?,?,?,?,?,?)')
      .run(`tk_${ulid()}`, id, hashToken(raw), 'bootstrap-admin', 'admin', now)
    audit(db, id, 'host.admin_token', now)
  })()
  return raw
}

/** Replaces the codes and devices that earlier unfinished attempts left under this label. */
export function issueHostPairCode(db: Db, deviceLabel: string): string {
  const code = generatePairCode()
  const now = new Date().toISOString()
  const id = hostId(db)
  db.transaction(() => {
    db.prepare("UPDATE token SET revoked_at=? WHERE human_id=? AND label=? AND tier='human' AND revoked_at IS NULL").run(now, id, deviceLabel)
    db.prepare('DELETE FROM pair_code WHERE human_id=?').run(id)
    db.prepare('INSERT INTO pair_code(code_hash,human_id,tier,expires_at,created_at) VALUES (?,?,?,?,?)')
      .run(hashToken(code), id, 'human', new Date(Date.now() + PAIR_CODE_TTL_MS).toISOString(), now)
    audit(db, id, 'host.pair_code', now)
  })()
  return code
}
