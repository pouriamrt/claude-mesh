import { createInterface } from 'node:readline/promises'

export async function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error(`There is no terminal to ask "${question.trim()}" in. Pass the answers as options; see --help.`)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try { return (await rl.question(question)).trim() }
  finally { rl.close() }
}

/** Returns the index of the chosen line; the first is the default. */
export async function choose(question: string, choices: string[]): Promise<number> {
  if (!process.stdin.isTTY || choices.length === 1) return 0
  console.log(question)
  choices.forEach((c, i) => console.log(`  ${i + 1}. ${c}`))
  for (;;) {
    const answer = await ask('Choose [1]: ')
    const n = answer === '' ? 1 : Number(answer)
    if (Number.isInteger(n) && n >= 1 && n <= choices.length) return n - 1
  }
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error('This needs a confirmation. Add --yes to go ahead without being asked.')
  return /^y(es)?$/i.test(await ask(`${question} [y/N] `))
}
