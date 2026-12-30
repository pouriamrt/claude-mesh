import { describe, expect, it } from 'vitest'
import { parse } from './args.ts'

const read = (args: string[], max = 2) => parse(args, { relay: 'string', force: 'boolean' }, max, 'mesh x <a>')

describe('parse', () => {
  it.each([[['a', '--relay', 'http://a']], [['--relay=http://a', 'a']]])('reads %j', args => {
    expect(read(args)).toEqual({ values: { relay: 'http://a' }, positionals: ['a'] })
  })
  it('leaves everything after -- alone', () => {
    expect(read(['a', '--', '--relay=http://evil'])).toEqual({ values: {}, positionals: ['a', '--relay=http://evil'] })
  })
  it.each([[['--rely', 'x']], [['--relay']], [['--relay', '--force']], [['a', 'b', 'c']]])('refuses %j and shows the usage', args => {
    expect(() => read(args)).toThrow('usage: mesh x <a>')
  })
})
