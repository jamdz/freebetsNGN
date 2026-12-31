import { NextRequest, NextResponse } from 'next/server'
import { processNotificationOutbox } from '@/lib/notifications'
import { handleTronPayoutCron } from '@/lib/server/tron/cron'
import { runTronPayoutCron } from '@/lib/server/tron/payout'

export const runtime = 'nodejs'
export const maxDuration = 60
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const result = await handleTronPayoutCron({
    authorization: request.headers.get('authorization'),
    secret: process.env.CRON_SECRET,
    run: async () => {
      const run = await runTronPayoutCron()
      const notifications = await processNotificationOutbox(25)
      return { ...run, notifications }
    },
  })
  return NextResponse.json(result.body, { status: result.status })
}
