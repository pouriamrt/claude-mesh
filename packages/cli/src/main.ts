import { existsSync, readFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join as joinPath } from 'node:path'
import spawn from 'cross-spawn'
import { TEAM_BROADCAST_HANDLE } from '@claude-mesh/shared'
import { readAdminToken, resolveAdminRelayUrl, runAdmin } from '../../peer-agent/src/cli/admin.ts'
import { parse } from '../../peer-agent/src/cli/args.ts'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { resolveRelayUrl } from '../../peer-agent/src/cli/relay-url.ts'
import { runRespond } from '../../peer-agent/src/cli/respond.ts'
import { runSend } from '../../peer-agent/src/cli/send.ts'
import { runAddDevice } from './add-device.ts'
import { runApprovals } from './approvals.ts'
import { openBrowser, runDashboard } from './dashboard.ts'
import { runDoctor, type DoctorOpts } from './doctor.ts'
import { runInvite } from './invite.ts'
import { runJoin } from './join.ts'
import { launchClaude } from './launch.ts'
import { chooseListen, lanIps, tailscaleIp } from './listen.ts'
import { meshDir } from './pairing.ts'
import { ask, choose, confirm } from './prompt.ts'
import { agentPath, registerMcp, runCommand } from './register.ts'
import { readListen, runUp } from './up.ts'

interface Command {
  usage: string
  summary: string
  /** Set when --help belongs to the program being started. */
  ownsHelp?: true
  /** Resolves to an exit code; nothing means success. */
  run: (args: string[]) => Promise<number | void>
}

const out = (s: string): void => console.log(s)

const COMMANDS: Record<string, Command> = {
  up: {
    usage: 'mesh up [--host <address>] [--port <n>] [--url <public address>] [--team <name>] [--handle <you>] [--force]',
    summary: 'Host a relay for your team on this machine',
    run: up,
  },
  invite: {
    usage: 'mesh invite <handle> [--reset [--yes]] [--relay <url>]',
    summary: 'Create an invite for a teammate (host only)',
    run: invite,
  },
  join: {
    usage: "mesh join '<invite>' [--label <device>] [--force]",
    summary: 'Join a team with the invite its host sent you',
    run: join,
  },
  claude: {
    usage: 'mesh claude [claude arguments]',
    summary: "Start Claude Code so teammates' messages can arrive",
    ownsHelp: true,
    // stderr, so `mesh claude -p ... | cat` pipes only Claude's output.
    run: args => launchClaude({ args, spawn, out: s => console.error(s) }),
  },
  dashboard: {
    usage: 'mesh dashboard [--print]',
    summary: 'Open your messages, approvals and team in the browser',
    run: dashboard,
  },
  approvals: {
    usage: 'mesh approvals [<teammate> | --team | --off]',
    summary: 'Choose who else may answer your permission prompts',
    run: approvals,
  },
  'add-device': {
    usage: 'mesh add-device',
    summary: 'Connect another machine of yours',
    run: async args => {
      parse(args, {}, 0, COMMANDS['add-device']!.usage)
      await runAddDevice({ home: homedir(), out })
    },
  },
  doctor: {
    usage: 'mesh doctor',
    summary: 'Check this machine and say how to fix what is wrong',
    run: async () => await runDoctor({ ...environment(), out }) ? 0 : 1,
  },
  send: {
    usage: 'mesh send <to> <content> [--relay <url>]',
    summary: 'Send a message to a teammate, or to @team',
    run: runSend,
  },
  respond: {
    usage: 'mesh respond <request_id> allow|deny [--reason "..."] [--relay <url>]',
    summary: "Answer a teammate's permission request",
    run: runRespond,
  },
  pair: {
    usage: 'mesh pair <pair-code> --relay <url> [--label <device>]',
    summary: 'Connect this machine with a bare pair code',
    run: pair,
  },
  admin: {
    usage: 'mesh admin <bootstrap|add-user|disable-user|delete-user|purge-inactive|revoke-token|audit>',
    summary: 'Manage users, devices and the audit log',
    run: runAdmin,
  },
}

function environment(): DoctorOpts {
  return { home: homedir(), env: process.env, nodeVersion: process.versions.node, agent: agentPath(), run: runCommand }
}

// The relay rejects labels over 64 characters.
const deviceLabel = (given?: string): string => (given ?? hostname()).slice(0, 64) || 'device'

function usageError(name: string): Error {
  return new Error(`usage: ${COMMANDS[name]!.usage}`)
}

async function up(args: string[]): Promise<void> {
  const { values: v } = parse(args, {
    host: 'string', port: 'string', url: 'string', team: 'string', handle: 'string', force: 'boolean',
  }, 0, COMMANDS.up!.usage)
  const dataDir = process.env.MESH_DATA ?? joinPath(meshDir(homedir()), 'relay')
  await runUp({
    home: homedir(), dataDir, agent: agentPath(), run: runCommand, force: v.force ?? false,
    team: v.team, handle: v.handle, prompt: ask, out,
    listen: () => chooseListen({
      host: v.host, port: v.port === undefined ? undefined : Number(v.port), url: v.url,
      saved: readListen(dataDir), tailscaleIp: () => tailscaleIp(runCommand), lanIps, ask: choose,
    }),
  })
}

async function dashboard(args: string[]): Promise<void> {
  const { values: { print } } = parse(args, { print: 'boolean' }, 0, COMMANDS.dashboard!.usage)
  await runDashboard({ home: homedir(), print: print ?? false, open: openBrowser, out })
}

async function approvals(args: string[]): Promise<void> {
  const { values: { off, team }, positionals: [to] } = parse(args, { off: 'boolean', team: 'boolean' }, 1, COMMANDS.approvals!.usage)
  if ([off, team, to].filter(Boolean).length > 1) throw usageError('approvals')
  // PowerShell drops an unquoted @team, hence the option.
  await runApprovals({ home: homedir(), to: team ? TEAM_BROADCAST_HANDLE : to, off: off ?? false, out })
}

async function invite(args: string[]): Promise<void> {
  const { values: v, positionals: [handle] } = parse(args, { reset: 'boolean', yes: 'boolean', relay: 'string' }, 1, COMMANDS.invite!.usage)
  if (!handle) throw usageError('invite')
  if (!existsSync(joinPath(meshDir(homedir()), 'admin-token'))) {
    throw new Error('Only the machine that hosts the relay can create invites. Hosting with Docker? See "mesh admin bootstrap" in the README.')
  }
  await runInvite({
    handle, reset: v.reset ?? false, yes: v.yes ?? false,
    relayUrl: resolveAdminRelayUrl(v.relay), adminToken: readAdminToken(), confirm, out,
  })
}

async function join(args: string[]): Promise<number> {
  const { values: v, positionals: [invite] } = parse(args, { label: 'string', force: 'boolean' }, 1, COMMANDS.join!.usage)
  if (!invite) throw usageError('join')
  const ok = await runJoin({ ...environment(), invite, force: v.force ?? false, label: deviceLabel(v.label), out })
  return ok ? 0 : 1
}

async function pair(args: string[]): Promise<number> {
  const { values: v, positionals } = parse(args, { label: 'string', relay: 'string' }, 1, COMMANDS.pair!.usage)
  const pairCode = positionals[0] ?? process.env.MESH_PAIR_CODE
  if (!pairCode) throw usageError('pair')
  await runPair({
    relayUrl: resolveRelayUrl(v.relay),
    pairCode,
    deviceLabel: deviceLabel(v.label),
    home: homedir(),
  })
  const r = await registerMcp({ agent: agentPath(), run: runCommand })
  if (r.ok) {
    out('OK Registered with Claude Code')
    return 0
  }
  out(`Couldn't register with Claude Code: ${r.reason}\nRun this yourself:\n  ${r.command}`)
  return 1
}

function help(): string {
  const width = Math.max(...Object.keys(COMMANDS).map(c => c.length))
  const lines = Object.entries(COMMANDS).map(([name, c]) => `  ${name.padEnd(width)}  ${c.summary}`)
  return ['usage: mesh <command>', '', ...lines, '', 'mesh <command> --help shows the options. mesh --version shows the version.'].join('\n')
}

// package.json is one level up from both src/ and the bundled dist/.
const version = (): string => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const isHelp = (a: string | undefined): boolean => a === '--help' || a === '-h'

export async function main(argv: string[]): Promise<number> {
  const [name, ...args] = argv
  if (name === undefined || isHelp(name) || name === 'help') {
    out(help())
    return 0
  }
  if (name === '--version' || name === '-v') {
    out(version())
    return 0
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
  if (!command) {
    console.error(`Unknown command "${name}". See mesh --help.`)
    return 2
  }
  // After "--" it is content: mesh send bob -- --help
  const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args
  if (options.some(isHelp) && !command.ownsHelp) {
    out(`${command.summary}\n\nusage: ${command.usage}`)
    return 0
  }
  try {
    return (await command.run(args)) ?? 0
  } catch (err) {
    // Node reports every connection problem as "TypeError: fetch failed".
    const unreachable = err instanceof TypeError && err.message === 'fetch failed'
    console.error(unreachable ? 'Can\'t reach the relay. Run "mesh doctor" to see why.' : err instanceof Error ? err.message : String(err))
    return 1
  }
}
