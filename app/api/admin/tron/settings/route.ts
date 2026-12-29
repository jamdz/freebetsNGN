import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { loadTronSettings } from '@/lib/server/tron/rates'

const settingsSchema = z.object({
  rate_source: z.enum(['manual', 'coingecko']).optional(),
  manual_ngn_per_trx_micro: z.number().int().positive().max(9_000_000_000_000).nullable().optional(),
  manual_usd_per_trx_micro: z.number().int().positive().max(9_000_000_000_000).nullable().optional(),
  markup_bps: z.number().int().min(0).max(5000).optional(),
  max_rate_age_minutes: z.number().int().min(1).max(1440).optional(),
  compute_rate_at: z.enum(['request', 'send']).optional(),
  deviation_threshold_bps: z.number().int().min(0).max(5000).optional(),
  auto_batch_enabled: z.boolean().optional(),
  auto_batch_max_items: z.number().int().min(1).max(25).optional(),
}).strict()

const bodySchema = z.object({
  admin_password: z.string().min(1),
  tron_enabled: z.boolean().optional(),
  settings: settingsSchema.optional(),
})

export async function PATCH(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid TRX settings.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })
  const db = auth.supabase
  const admin = process.env.ADMIN_EMAIL ?? 'admin'

  const current = await loadTronSettings(db)
  if (!current) return NextResponse.json({ error: 'TRX payout settings table is missing. Apply the TRON migration first.' }, { status: 409 })

  if (parsed.data.tron_enabled !== undefined) {
    const { data: config, error: configError } = await db.from('app_config').select('withdrawal_rules').eq('id', true).maybeSingle()
    if (configError) return NextResponse.json({ error: 'Unable to load withdrawal rules.' }, { status: 500 })
    const mergedRules = { ...((config?.withdrawal_rules ?? {}) as Record<string, unknown>), tronEnabled: parsed.data.tron_enabled }
    const { error: rulesError } = await db.from('app_config').update({ withdrawal_rules: mergedRules }).eq('id', true)
    if (rulesError) return NextResponse.json({ error: 'Unable to update the TRX switch.' }, { status: 500 })
    await writeAudit(db, 'update_withdrawal_rules', 'app_config', null, { tronEnabled: parsed.data.tron_enabled })
  }

  const patch = parsed.data.settings
  if (patch && Object.keys(patch).length > 0) {
    const nextSource = patch.rate_source ?? current.rate_source
    const nextManualNgn = patch.manual_ngn_per_trx_micro !== undefined ? patch.manual_ngn_per_trx_micro : (current.manual_ngn_per_trx_micro === null ? null : Number(current.manual_ngn_per_trx_micro))
    const nextManualUsd = patch.manual_usd_per_trx_micro !== undefined ? patch.manual_usd_per_trx_micro : (current.manual_usd_per_trx_micro === null ? null : Number(current.manual_usd_per_trx_micro))
    if (nextSource === 'manual' && (!nextManualNgn || nextManualNgn <= 0)) {
      return NextResponse.json({ error: 'Enter the manual NGN-per-TRX rate before using manual rates.' }, { status: 400 })
    }
    const manualChanged = nextManualNgn !== (current.manual_ngn_per_trx_micro === null ? null : Number(current.manual_ngn_per_trx_micro))
      || nextManualUsd !== (current.manual_usd_per_trx_micro === null ? null : Number(current.manual_usd_per_trx_micro))
    const now = new Date().toISOString()
    const update: Record<string, unknown> = { ...patch, updated_at: now, updated_by: admin }
    if (manualChanged) update.manual_rates_updated_at = now
    const { error: updateError } = await db.from('tron_payout_settings').update(update).eq('id', true)
    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 })
    await writeAudit(db, 'update_tron_settings', 'tron_payout_settings', null, { ...patch })
  }

  return NextResponse.json({ ok: true })
}
