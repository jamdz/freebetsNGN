import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { loadTronSettings, resolveTronRate } from '@/lib/server/tron/rates'

const schema = z.object({ admin_password: z.string().min(1) }).strict()

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Admin password required.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  const settings = await loadTronSettings(auth.supabase)
  if (!settings) return NextResponse.json({ error: 'TRX payout settings table is missing. Apply the TRON migration first.' }, { status: 409 })
  if (settings.rate_source !== 'coingecko') return NextResponse.json({ error: 'Switch the rate source to CoinGecko before refreshing live rates.' }, { status: 400 })

  const resolved = await resolveTronRate(auth.supabase, { ...settings, cached_rate_at: null }, { allowFetch: true })
  if ('error' in resolved) return NextResponse.json({ error: resolved.error }, { status: 502 })
  await writeAudit(auth.supabase, 'refresh_tron_rate', 'tron_payout_settings', null, { source: resolved.rate.source })
  return NextResponse.json({
    rate: {
      ngn_per_trx_micro: Number(resolved.rate.ngnPerTrxMicro),
      usd_per_trx_micro: resolved.rate.usdPerTrxMicro === null ? null : Number(resolved.rate.usdPerTrxMicro),
      base_ngn_per_trx_micro: Number(resolved.rate.baseNgnPerTrxMicro),
      source: resolved.rate.source,
      at: resolved.rate.at,
    },
  })
}
