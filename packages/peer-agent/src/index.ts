#!/usr/bin/env node
import { logJson } from './logger.ts'
import { describeError, runAgent } from './run-agent.ts'

runAgent().catch(err => {
  logJson('error', 'peer.fatal', describeError(err))
  process.exit(1)
})
