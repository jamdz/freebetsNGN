import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { processNotificationOutbox } from '@/lib/notifications'
import { loadTronSettings } from '@/lib/server/tron/rates'
import { processTronBatch } from '@/lib/server/tron/payout'

export const runtime = 'nodejs'

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  return Boolean(secret) && request.headers.get('authorization') === `Bearer ${secret}`
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createAdminClient()
  const settings = await loadTronSettings(supabase)
  if (!settings) {
    const notifications = await processNotificationOutbox(25)
    return NextResponse.json({ message: 'TRX payouts are not configured', batch: null, notifications })
  }
  // Approved payouts are only sent automatically when the admin enabled automatic batches.
  // In-flight broadcasts are always reconciled so a sent transaction can still be finalized.
  const batch = await processTronBatch({ actor: 'cron', db: supabase, includeApproved: settings.auto_batch_enabled })
  const notifications = await processNotificationOutbox(25)
  return NextResponse.json({ batch, notifications })
}
