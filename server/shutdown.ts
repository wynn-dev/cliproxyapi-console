import { flushLimitHistory } from './limit-history.ts'
import { supervisor } from './supervisor.ts'
import { flushUsageSpool } from './usage.ts'

/** Saves what needs saving and stops CLIProxyAPI, then exits. */
export async function shutdown(code = 0) {
  try {
    flushLimitHistory(true)
  } catch (err) {
    console.error(`Could not save limit history: ${err instanceof Error ? err.message : err}`)
  }
  await supervisor.stop()
  await supervisor.usagePoll
  while (!flushUsageSpool()) {
    console.error('Waiting for storage to recover before exiting with unsaved usage.')
    await new Promise(resolve => setTimeout(resolve, 5000))
  }
  process.exit(code)
}
