import { openDatabase, type Db } from '../../src/db/db.ts'
import { MessageStore } from '../../src/messages/store.ts'
import { Fanout } from '../../src/fanout.ts'
import { PresenceRegistry } from '../../src/presence/registry.ts'
import { buildApp } from '../../src/app.ts'
import { generateRawToken, hashToken } from '../../src/auth/hash.ts'

/** alice is the admin; bob and carol are not. Each has one device, `tk_<handle>`. */
export function team(now: () => Date = () => new Date()) {
  const db: Db = openDatabase(':memory:')
  const fanout = new Fanout()
  const app = buildApp({ db, store: new MessageStore(db), fanout, presence: new PresenceRegistry(), now })
  const at = now().toISOString()
  db.prepare('INSERT INTO team(id,name,retention_days,created_at) VALUES (?,?,?,?)').run('t1', 'acme', 7, at)
  const add = (handle: string, tier: 'human' | 'admin'): string => {
    const raw = generateRawToken()
    db.prepare('INSERT INTO human(id,team_id,handle,display_name,created_at,last_active_at) VALUES (?,?,?,?,?,?)')
      .run(`h_${handle}`, 't1', handle, handle, at, at)
    db.prepare('INSERT INTO token(id,human_id,token_hash,label,tier,created_at) VALUES (?,?,?,?,?,?)')
      .run(`tk_${handle}`, `h_${handle}`, hashToken(raw), 'laptop', tier, at)
    return raw
  }
  const tokens = { alice: add('alice', 'admin'), bob: add('bob', 'human'), carol: add('carol', 'human') }

  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as any }
  }
  const signIn = async (token: string): Promise<string> => {
    const { body: { code } } = await call(token, 'POST', '/v1/web/login')
    return (await call(null, 'POST', '/v1/web/session', { code })).body.token as string
  }
  return { db, app, fanout, tokens, call, signIn }
}
