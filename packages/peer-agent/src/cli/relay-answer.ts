import type { z } from 'zod'

/** Drops control characters, so a hostile relay can't drive the terminal its answer is printed in. */
export const printable = (s: string): string => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')

export const relayText = async (res: Response): Promise<string> => printable(await res.text())

export function parseAnswer<S extends z.ZodTypeAny>(schema: S, text: string): z.output<S> {
  let json: unknown
  try { json = JSON.parse(text) } catch { /* reported below */ }
  const r = schema.safeParse(json)
  if (!r.success) throw new Error('The relay sent an unexpected answer. Check that the address is right and that its version matches this one.')
  return r.data
}
