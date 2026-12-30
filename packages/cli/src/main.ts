import { homedir, hostname } from 'node:os'
import { readAdminToken, runAdmin } from '../../peer-agent/src/cli/admin.ts'
import { runPair } from '../../peer-agent/src/cli/pair.ts'
import { resolveRelayUrl } from '../../peer-agent/src/cli/relay-url.ts'
import { runRespond } from '../../peer-agent/src/cli/respond.ts'
import { runSend } from '../../peer-agent/src/cli/send.ts'
import { argValue } from './args.ts'
import { runDoctor, type DoctorOpts } from './doctor.ts'
import { runInvite } from './invite.ts'
import { confirm } from './prompt.ts'
import { agentPath, registerMcp, runCommand } from './register.ts'

interface Command {
  usage: string
  summary: string
  /** Resolves to an exit code; nothing means success. */
  run: (args: string[]) => Promise<number | void>
}

const out = (s: string): void => console.log(s)

const COMMANDS: Record<string, Command> = {
  invite: {
    usage: 'mesh invite <handle> [--reset [--yes]] [--relay <url>]',
    summary: 'Create an invite for a teammate (host only)',
    run: invite,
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

function usageError(name: string): Error {
  return new Error(`usage: ${COMMANDS[name]!.usage}`)
}

async function invite(args: string[]): Promise<void> {
  const handle = args[0]
  if (!handle || handle.startsWith('-')) throw usageError('invite')
  await runInvite({
    handle, reset: args.includes('--reset'), yes: args.includes('--yes'), home: homedir(),
    relayUrl: resolveRelayUrl(args), adminToken: readAdminToken(), confirm, out,
  })
}

async function pair(args: string[]): Promise<number> {
  const pairCode = args.find(a => a.startsWith('MESH-')) ?? process.env.MESH_PAIR_CODE
  if (!pairCode) throw usageError('pair')
  await runPair({
    relayUrl: resolveRelayUrl(args),
    pairCode,
    deviceLabel: argValue(args, '--label') ?? hostname().slice(0, 64),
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
  return ['usage: mesh <command>', '', ...lines, '', 'mesh <command> --help shows the options.'].join('\n')
}

const isHelp = (a: string | undefined): boolean => a === '--help' || a === '-h'

export async function main(argv: string[]): Promise<number> {
  const [name, ...args] = argv
  if (name === undefined || isHelp(name) || name === 'help') {
    out(help())
    return 0
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
  if (!command) {
    console.error(`Unknown command "${name}". See mesh --help.`)
    return 2
  }
  if (isHelp(args[0])) {
    out(`${command.summary}\n\nusage: ${command.usage}`)
    return 0
  }
  try {
    return (await command.run(args)) ?? 0
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    return 1
  }
}
