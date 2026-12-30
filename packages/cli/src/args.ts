import { parseArgs } from 'node:util'

type Kinds = Record<string, 'string' | 'boolean'>
type Values<K extends Kinds> = { [N in keyof K]?: K[N] extends 'string' ? string : boolean }

/** Strict: a mistyped option must not silently fall back to a default, such as a wider listen address. */
export function parse<K extends Kinds>(args: string[], kinds: K, maxPositionals: number, usage: string): { values: Values<K>; positionals: string[] } {
  const options = Object.fromEntries(Object.entries(kinds).map(([name, type]) => [name, { type }]))
  let r: ReturnType<typeof parseArgs>
  try { r = parseArgs({ args, options, allowPositionals: true }) }
  catch (err) { throw new Error(`${(err as Error).message}\nusage: ${usage}`) }
  if (r.positionals.length > maxPositionals) throw new Error(`usage: ${usage}`)
  return { values: r.values as Values<K>, positionals: r.positionals }
}
