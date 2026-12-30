import type spawnType from 'cross-spawn'
import { INSTALL_CLAUDE } from './doctor.ts'
import { findCommand, SERVER_NAME } from './register.ts'

const FLAG = '--dangerously-load-development-channels'

export function launchClaude(o: { args: string[]; spawn: typeof spawnType; out: (s: string) => void }): Promise<number> {
  o.out(`Starting Claude Code with ${FLAG} so teammates' messages can arrive.`)
  if (o.args.includes('-p') || o.args.includes('--print')) o.out("Messages from teammates don't arrive in -p mode.")

  const claude = findCommand('claude')
  if (claude === null) {
    o.out(INSTALL_CLAUDE)
    return Promise.resolve(127)
  }
  return new Promise((resolve, reject) => {
    // Ctrl-C reaches both processes; Claude decides what it means.
    const ignore = (): void => {}
    process.on('SIGINT', ignore)
    // `=`, because the flag takes any words after it as more channels, including a prompt.
    const child = o.spawn(claude, [`${FLAG}=server:${SERVER_NAME}`, ...o.args], { stdio: 'inherit' })
    child.once('error', (err: NodeJS.ErrnoException) => {
      process.off('SIGINT', ignore)
      if (err.code !== 'ENOENT') return reject(err)
      o.out(INSTALL_CLAUDE)
      resolve(127)
    })
    child.once('close', code => {
      process.off('SIGINT', ignore)
      resolve(code ?? 1)
    })
  })
}
