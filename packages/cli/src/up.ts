import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HANDLE_REGEX } from '@claude-mesh/shared'
import { ulid } from 'ulid'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { initTeam } from '../../relay/src/cli/init.ts'
import { startServer } from '../../relay/src/cli/serve.ts'
import { openDatabase } from '../../relay/src/db/db.ts'
import { setLogLevel } from '../../relay/src/logger.ts'
import { HANDLE_RULE } from './invite.ts'
import { assertInstalled } from './join.ts'
import type { Listen } from './listen.ts'
import { currentPairing, meshDir } from './pairing.ts'
import { registerMcp, type Run } from './register.ts'

export interface UpOpts {
  home: string
  dataDir: string
  agent: string
  run: Run
  force: boolean
  team?: string | undefined
  handle?: string | undefined
  listen: () => Promise<Listen>
  prompt: (question: string) => Promise<string>
  out: (s: string) => void
}

const SECRET = { mode: 0o600 }
const dbPath = (dataDir: string): string => join(dataDir, 'mesh.sqlite')
const listenPath = (dataDir: string): string => join(dataDir, 'relay.json')
const hostCodePath = (dataDir: string): string => join(dataDir, 'host.paircode')

export function readListen(dataDir: string): Listen | undefined {
  try { return JSON.parse(readFileSync(listenPath(dataDir), 'utf8')) as Listen }
  catch { return undefined }
}

function teamName(dataDir: string): string | undefined {
  if (!existsSync(dbPath(dataDir))) return undefined
  const db = openDatabase(dbPath(dataDir))
  try { return (db.prepare('SELECT name FROM team').get() as { name: string } | undefined)?.name }
  finally { db.close() }
}

async function askTeam(o: UpOpts): Promise<{ team: string; handle: string }> {
  let team = o.team?.trim() ?? ''
  while (!team) team = (await o.prompt('Team name: ')).trim()
  let handle = o.handle ?? await o.prompt('Your handle, which teammates send messages to: ')
  while (!HANDLE_REGEX.test(handle)) {
    o.out(`"${handle}" can't be used. ${HANDLE_RULE}`)
    handle = await o.prompt('Your handle: ')
  }
  return { team, handle }
}

function createTeam(o: UpOpts, { team, handle }: { team: string; handle: string }): void {
  mkdirSync(o.dataDir, { recursive: true, mode: 0o700 })
  const db = openDatabase(dbPath(o.dataDir))
  try {
    const r = initTeam(db, { team_id: `team_${ulid()}`, team_name: team, admin_handle: handle, admin_display_name: handle })
    // Written before anything can fail: these secrets exist nowhere else, and the next run resumes from them.
    mkdirSync(meshDir(o.home), { recursive: true, mode: 0o700 })
    writeFileSync(join(meshDir(o.home), 'admin-token'), r.admin_token, SECRET)
    writeFileSync(hostCodePath(o.dataDir), r.human_pair_code, SECRET)
  } finally {
    db.close()
  }
}

async function listening(o: UpOpts, at: Listen): Promise<ReturnType<typeof startServer>> {
  const server = startServer({ db_path: dbPath(o.dataDir), port: at.port, host: at.host })
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Port ${at.port} is already in use. If that is another relay, stop it. Otherwise pick a port: mesh up --port <n>`))
      } else if (err.code === 'EADDRNOTAVAIL') {
        reject(new Error(`This machine no longer has the address ${at.host}. Reconnect that network, or choose another: mesh up --host <address>\nTeammates who already joined will need a new invite if the address changes.`))
      } else {
        reject(new Error(`Can't listen on ${at.host}:${at.port}: ${err.message}`))
      }
    })
  })
  return server
}

async function pairHost(o: UpOpts, at: Listen): Promise<void> {
  // Talk to the relay directly: the public URL may be a proxy that isn't running yet.
  const local = `http://${at.host === '0.0.0.0' ? '127.0.0.1' : at.host === '::' ? '[::1]' : at.host}:${at.port}`
  const viaLocal = ((url: URL, init: RequestInit) => fetch(new URL(url.pathname, local), init)) as typeof fetch
  try {
    await runPair({
      relayUrl: at.url, pairCode: readFileSync(hostCodePath(o.dataDir), 'utf8'),
      deviceLabel: 'relay host', home: o.home, fetch: viaLocal, out: () => {},
    })
  } catch (err) {
    if (String(err).includes('code_expired')) {
      throw new Error(`Setup was interrupted more than a day ago. Delete ${o.dataDir} and run mesh up again.`)
    }
    throw err
  }
  const r = await registerMcp({ agent: o.agent, run: o.run })
  if (!r.ok) o.out(`Couldn't register with Claude Code: ${r.reason}\nOnce that is fixed, run:\n  ${r.command}\n`)
  rmSync(hostCodePath(o.dataDir))
}

function followNewAddress(home: string, from: string | undefined, to: string): void {
  if (from === undefined || from === to || currentPairing(home)?.relayUrl !== from) return
  const path = join(meshDir(home), 'config.json')
  const cfg = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  writeFileSync(path, JSON.stringify({ ...cfg, relay_url: to }, null, 2))
}

export async function runUp(o: UpOpts): Promise<{ url: string; close: () => Promise<void> }> {
  assertInstalled(o.agent)
  let team = teamName(o.dataDir)
  if (team === undefined && !o.force) {
    const current = currentPairing(o.home)
    if (current) throw new Error(`This machine is already paired as "${current.handle}" with ${current.relayUrl}. To replace that with a new relay: mesh up --force`)
    if (existsSync(join(meshDir(o.home), 'admin-token'))) throw new Error('This machine already manages another relay. To replace its admin token: mesh up --force')
  }

  const at = await o.listen()
  if (team === undefined) {
    const answers = await askTeam(o)
    createTeam(o, answers)
    team = answers.team
  }

  setLogLevel('warn')
  const server = await listening(o, at)
  followNewAddress(o.home, readListen(o.dataDir)?.url, at.url)
  writeFileSync(listenPath(o.dataDir), JSON.stringify(at, null, 2))
  if (existsSync(hostCodePath(o.dataDir))) await pairHost(o, at)

  const me = currentPairing(o.home)
  o.out(`Relay running at ${at.url} (team "${team}")`)
  if (me?.relayUrl === at.url) o.out(`You are "${me.handle}" on this machine.`)
  o.out('\nInvite a teammate, in another terminal:  mesh invite <handle>')
  o.out('Start Claude Code:                       mesh claude')
  o.out('\nKeep this window open. Ctrl-C stops the relay.')

  return {
    url: at.url,
    close: () => new Promise(resolve => {
      server.close(() => resolve())
      // Open message streams would otherwise keep close() waiting forever.
      if ('closeAllConnections' in server) server.closeAllConnections()
    }),
  }
}
