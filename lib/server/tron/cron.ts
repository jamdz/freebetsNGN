import 'server-only'
import { cronAuthorized } from '@/lib/tron/cron-auth'

export type TronCronResponse = { status: number; body: Record<string, unknown> }

/**
 * Shared by /api/cron/tron-payouts and the tests: CRON_SECRET bearer auth first, then the run.
 * Nothing runs (and no batch is recorded) unless the bearer token matches.
 */
export async function handleTronPayoutCron(input: {
  authorization: string | null
  secret: string | undefined
  run: () => Promise<Record<string, unknown>>
}): Promise<TronCronResponse> {
  if (!cronAuthorized(input.authorization, input.secret)) {
    return { status: 401, body: { error: 'Unauthorized' } }
  }
  try {
    return { status: 200, body: await input.run() }
  } catch {
    console.error('[tron-cron] tron payout cron run failed')
    return { status: 500, body: { error: 'TRX payout cron failed' } }
  }
}
