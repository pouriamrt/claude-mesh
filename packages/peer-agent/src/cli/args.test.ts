import { describe, expect, it } from 'vitest'
import { argValue } from './args.ts'

describe('argValue', () => {
  it.each([[['--relay', 'http://a']], [['x', '--relay=http://a']]])('reads %j', args => {
    expect(argValue(args, '--relay')).toBe('http://a')
  })
  it('is undefined when the flag or its value is missing', () => {
    expect(argValue([], '--relay')).toBeUndefined()
    expect(argValue(['--relay'], '--relay')).toBeUndefined()
    expect(argValue(['--relayed=x'], '--relay')).toBeUndefined()
  })
})
