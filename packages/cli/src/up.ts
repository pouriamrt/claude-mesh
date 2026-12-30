import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { HANDLE_REGEX } from '@claude-mesh/shared'
import { ulid } from 'ulid'
import { readAdminRelay, saveAdminRelay, saveAdminToken } from '../../peer-agent/src/cli/admin.ts'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { readTokenFile, writePrivate } from '../../peer-agent/src/cli/token-file.ts'
import { assertTokenNotInRepo } from '../../peer-agent/src/config.ts'
import { isAdminToken, issueAdminToken, issueHostPairCode } from '../../relay/src/cli/host.ts'
import { initTeam } from '../../relay/src/cli/init.ts'
import { startServer } from '../../relay/src/cli/serve.ts'
import { openDatabase } from '../../relay/src/db/db.ts'
import { setLogLevel } from '../../relay/src/logger.ts'
import { HANDLE_RULE } from './invite.ts'
import { assertInstalled } from './join.ts'
import { plainUrl, type Listen } from './listen.ts'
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

const dbPath = (dataDir: string): string => join(dataDir, 'mesh.sqlite')
const listenPath = (dataDir: string): string => join(dataDir, 'relay.json')
/** Exists from before the team is created until this machine is paired and registered. */
const unfinishedPath = (dataDir: string): string => join(dataDir, 'setup-unfinished')
const adminTokenPath = (home: string): string => join(meshDir(home), 'admin-token')
const HOST_LABEL = 'relay host'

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

function createTeam(o: UpOpts, relayUrl: string, { team, handle }: { team: string; handle: string }): void {
  mkdirSync(o.dataDir, { recursive: true, mode: 0o700 })
  writePrivate(unfinishedPath(o.dataDir), '')
  const db = openDatabase(dbPath(o.dataDir))
  try {
    const r = initTeam(db, { team_id: `team_${ulid()}`, team_name: team, admin_handle: handle, admin_display_name: handle })
    keepAdminToken(o, r.admin_token, relayUrl)
  } finally {
    db.close()
  }
}

function keepAdminToken(o: UpOpts, token: string, relayUrl: string): void {
  const backup = saveAdminToken({ home: o.home, token, relayUrl })
  if (backup) o.out(`This machine managed another relay. Its admin token is now in ${backup}\n`)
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

function stop(server: ReturnType<typeof startServer>): Promise<void> {
  return new Promise(resolve => {
    server.close(() => resolve())
    // Open message streams would otherwise keep close() waiting forever.
    if ('closeAllConnections' in server) server.closeAllConnections()
  })
}

const LOCAL: Record<string, string> = { '0.0.0.0': '127.0.0.1', '::': '::1', '::ffff:0:0': '127.0.0.1' }

/** Can be stopped at any point and run again: it takes nothing from earlier attempts. */
async function finishSetup(o: UpOpts, at: Listen): Promise<void> {
  const db = openDatabase(dbPath(o.dataDir))
  let pairCode: string
  try {
    const saved = adminTokenPath(o.home)
    if (existsSync(saved) && isAdminToken(db, readTokenFile(saved))) saveAdminRelay(o.home, at.url) // it may have moved since
    else keepAdminToken(o, issueAdminToken(db), at.url)
    pairCode = issueHostPairCode(db, HOST_LABEL)
  } finally {
    db.close()
  }
  // Talk to the relay directly: the public URL may be a proxy that isn't running yet.
  const local = plainUrl(LOCAL[at.host] ?? at.host, at.port)
  const viaLocal = ((url: URL, init: RequestInit) => fetch(new URL(url.pathname, local), init)) as typeof fetch
  await runPair({ relayUrl: at.url, pairCode, deviceLabel: HOST_LABEL, home: o.home, fetch: viaLocal, out: () => {} })
  const r = await registerMcp({ agent: o.agent, run: o.run })
  if (!r.ok) o.out(`Couldn't register with Claude Code: ${r.reason}\nOnce that is fixed, run:\n  ${r.command}\n`)
  rmSync(unfinishedPath(o.dataDir))
}

/** Refuses before anything that belongs to another team would be replaced. */
function assertNothingToReplace(o: UpOpts, exists: boolean): void {
  const current = currentPairing(o.home)
  const saved = adminTokenPath(o.home)
  const reasons = [
    ...(current && !(exists && current.relayUrl === readListen(o.dataDir)?.url) ? [`is paired as "${current.handle}" with ${current.relayUrl}`] : []),
    ...(existsSync(saved) && !(exists && ownsAdminToken(o.dataDir, saved)) ? ['manages another relay'] : []),
  ]
  if (reasons.length > 0) throw new Error(`This machine already ${reasons.join(' and ')}. To replace that with this relay: mesh up --force`)
}

function ownsAdminToken(dataDir: string, path: string): boolean {
  const db = openDatabase(dbPath(dataDir))
  try { return isAdminToken(db, readTokenFile(path)) } finally { db.close() }
}

function followNewAddress(home: string, from: string | undefined, to: string): void {
  if (from !== undefined && readAdminRelay(home) === from) saveAdminRelay(home, to)
  if (from === undefined || from === to || currentPairing(home)?.relayUrl !== from) return
  const path = join(meshDir(home), 'config.json')
  const cfg = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  writePrivate(path, JSON.stringify({ ...cfg, relay_url: to }, null, 2))
}

export async function runUp(o: UpOpts): Promise<{ url: string; close: () => Promise<void> }> {
  assertInstalled(o.agent)
  assertTokenNotInRepo(join(meshDir(o.home), 'token'))
  let team = teamName(o.dataDir)
  if (!o.force && (team === undefined || existsSync(unfinishedPath(o.dataDir)))) assertNothingToReplace(o, team !== undefined)

  const at = await o.listen()
  if (team === undefined) {
    const answers = await askTeam(o)
    createTeam(o, at.url, answers)
    team = answers.team
  }

  setLogLevel('warn')
  const server = await listening(o, at)
  try {
    followNewAddress(o.home, readListen(o.dataDir)?.url, at.url)
    writePrivate(listenPath(o.dataDir), JSON.stringify(at, null, 2))
    if (existsSync(unfinishedPath(o.dataDir))) await finishSetup(o, at)
  } catch (err) {
    await stop(server)
    throw err
  }

  const me = currentPairing(o.home)
  o.out(`Relay running at ${at.url} (team "${team}")`)
  if (me?.relayUrl === at.url) o.out(`You are "${me.handle}" on this machine.`)
  o.out('\nInvite a teammate, in another terminal:  mesh invite <handle>')
  o.out('Start Claude Code:                       mesh claude')
  o.out('See messages, approvals and the team:    mesh dashboard')
  o.out('\nKeep this window open. Ctrl-C stops the relay.')

  return { url: at.url, close: () => stop(server) }
}
