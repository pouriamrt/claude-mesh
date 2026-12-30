/** Reads `--flag value` or `--flag=value`. */
export function argValue(args: string[], flag: string): string | undefined {
  const i = args.findIndex(a => a === flag || a.startsWith(`${flag}=`))
  if (i < 0) return undefined
  return args[i] === flag ? args[i + 1] : args[i]!.slice(flag.length + 1)
}
