import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { buildApp } from '../../relay/src/app.ts'
import { initTeam } from '../../relay/src/cli/init.ts'
import { openDatabase, type Db } from '../../relay/src/db/db.ts'
import { Fanout } from '../../relay/src/fanout.ts'
import { MessageStore } from '../../relay/src/messages/store.ts'
import { PresenceRegistry } from '../../relay/src/presence/registry.ts'

export interface TestRelay { url: string; db: Db; adminToken: string; pairCode: string; close: () => Promise<void> }

/** A real relay on a free port, with "alice" as its admin. */
export async function startTestRelay(): Promise<TestRelay> {
  const db = openDatabase(':memory:')
  const init = initTeam(db, { team_id: 'team_t', team_name: 'acme', admin_handle: 'alice', admin_display_name: 'alice' })
  const app = buildApp({
    db, store: new MessageStore(db), fanout: new Fanout(), presence: new PresenceRegistry(), now: () => new Date(),
  })
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(resolve => server.once('listening', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    db, adminToken: init.admin_token, pairCode: init.human_pair_code,
    close: () => new Promise(resolve => server.close(() => { db.close(); resolve() })),
  }
}
