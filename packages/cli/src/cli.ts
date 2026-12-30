#!/usr/bin/env node
import { main } from './main.ts'

// exitCode, not exit(): output still being written to a pipe must not be cut off.
process.exitCode = await main(process.argv.slice(2))
