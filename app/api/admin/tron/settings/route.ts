import { z } from 'zod'
import { serviceClient, writeAudit } from '@/lib/admin-api'
import { requireTronAdminRead, requireTronAdminWrite, resolveAdminTronNetwork } from '@/lib/admin-tron'
import { canUseTronNetwork, getTronNetwork, isTronProduction } from '@/lib/server/tron/config'
import { loadTronSettings } from '@/lib/server/tron/settings'
import { serializeSettings } from '@/lib/server/tron/serialize'
import { getPublicWallet } from '@/lib/server/tron/wallet'
import { toWholeBigInt } from '@/lib/tron/amount'

export const runtime = 'nodejs'

const settingsPatchSchema = z.object({
  mode: z.enum(['manual', 'automatic']).optional(),
  paused: z.boolean().optional(),
  automation_enabled: z.boolean().optional(),
  max_per_withdrawal_ngn: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  per_user_daily_ngn: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  global_daily_ngn: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  batch_max_items: z.number().int().min(1).max(100).optional(),
  fee_buffer_sun: z.number().int().min(0).max(9_000_000_000_000_000).optional(),
  low_trx_alert_sun: z.number().int().min(0).max(9_000_000_000_000_000).optional(),
  review_threshold_ngn: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  deviation_pct: z.number().min(0).max(100).optional(),
  rate_mode: z.enum(['manual', 'api']).optional(),
  manual_trx_usd_micro: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  manual_ngn_per_usd_micro: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
  markup_pct: z.number().min(0).max(50).optional(),
  rate_max_age_minutes: z.number().int().min(1).max(1440).optional(),
  explorer_base: z.string().trim().max(200).nullable().optional(),
}).strict()

const putSchema = z.object({
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
  settings: settingsPatchSchema,
  tron_enabled: z.boolean().optional(),
  confirm_automate: z.string().max(40).optional(),
}).strict()

async function readRulesEnabled(db: ReturnType<typeof serviceClient>) {
  const { data } = await db.from('app_config').select('withdrawal_rules').eq('id', true).maybeSingle()
  return (data?.withdrawal_rules as Record<string, unknown> | null)?.tronEnabled === true
}

export async function GET() {
  const auth = await requireTronAdminRead()
  if ('response' in auth) return auth.response

  let network: 'nile' | 'mainnet' | null = null
  try { network = getTronNetwork() } catch { network = null }
  const settings = await loadTronSettings(auth.db)
  const tronEnabled = await readRulesEnabled(auth.db)

  return Response.json({
    migration_applied: Boolean(settings),
    settings: settings ? serializeSettings(settings) : null,
    tron_enabled: tronEnabled,
    network,
    testnet: network === 'nile',
    mainnet_allowed: network ? canUseTronNetwork(network) : false,
    production: isTronProduction(),
  })
}

export async function PUT(request: Request) {
  const parsed = putSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Check the TRX settings — one or more values are invalid.' }, { status: 400 })

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response
  const net = resolveAdminTronNetwork()
  if (!net.ok) return net.response

  const db = auth.db
  const current = await loadTronSettings(db)
  if (!current) return Response.json({ error: 'TRX payout settings are not available. Apply the wallet vault migration first.' }, { status: 409 })

  const patch = parsed.data.settings
  const changed: Record<string, unknown> = { ...patch }
  if (Object.keys(changed).length === 0 && parsed.data.tron_enabled === undefined) {
    return Response.json({ error: 'Nothing to change.' }, { status: 400 })
  }
  // Resuming clears the pause reason set by the kill switch or the circuit breaker.
  if (patch.paused === true) {
    changed.paused_reason = 'manual'
    changed.paused_at = new Date().toISOString()
    changed.paused_by = auth.email
  } else if (patch.paused === false) {
    changed.paused_reason = null
    changed.paused_at = null
    changed.paused_by = null
  }

  const nextMode = patch.mode ?? current.mode
  if (nextMode === 'automatic' && current.mode !== 'automatic' && parsed.data.confirm_automate !== 'AUTOMATE') {
    return Response.json({ error: 'Type AUTOMATE to switch TRX payouts to automatic mode.', code: 'automate_confirmation_required' }, { status: 409 })
  }
  if (nextMode === 'manual') {
    if (patch.automation_enabled === true) return Response.json({ error: 'Automatic payouts need automatic mode. Switch the mode first.' }, { status: 400 })
    if (patch.mode === 'manual') changed.automation_enabled = false
  }
  const nextAutomation = changed.automation_enabled !== undefined ? changed.automation_enabled : current.automation_enabled
  if (nextAutomation === true && nextMode !== 'automatic') {
    return Response.json({ error: 'Automatic payouts need automatic mode. Switch the mode first.' }, { status: 400 })
  }

  const nextRateMode = patch.rate_mode ?? current.rate_mode
  if (nextRateMode === 'manual') {
    const trxUsd = patch.manual_trx_usd_micro !== undefined ? patch.manual_trx_usd_micro : toWholeBigInt(current.manual_trx_usd_micro)
    const ngnUsd = patch.manual_ngn_per_usd_micro !== undefined ? patch.manual_ngn_per_usd_micro : toWholeBigInt(current.manual_ngn_per_usd_micro)
    if (!trxUsd || trxUsd <= 0n || !ngnUsd || ngnUsd <= 0n) {
      return Response.json({ error: 'Manual rate mode needs both a TRX/USD price and an NGN per USD rate.' }, { status: 400 })
    }
  }

  if (patch.explorer_base !== undefined) {
    const raw = patch.explorer_base?.trim() ?? ''
    if (!raw) {
      changed.explorer_base = null
    } else {
      let url: URL
      try { url = new URL(raw) } catch { return Response.json({ error: 'Explorer base must be a valid https URL.' }, { status: 400 }) }
      if (url.protocol !== 'https:' || url.username || url.password) return Response.json({ error: 'Explorer base must be a valid https URL.' }, { status: 400 })
      changed.explorer_base = url.toString().endsWith('/') ? url.toString() : `${url.toString()}/`
    }
  }
  for (const key of ['deviation_pct', 'markup_pct'] as const) {
    if (typeof changed[key] === 'number') changed[key] = Math.round((changed[key] as number) * 100) / 100
  }

  let fingerprint: string | null = null
  try { fingerprint = (await getPublicWallet(db)).fingerprint } catch { fingerprint = null }

  const { error: updateError } = await db.from('tron_payout_settings').update({
    ...changed,
    updated_at: new Date().toISOString(),
    updated_by: auth.email,
  }).eq('id', true)
  if (updateError) return Response.json({ error: 'Unable to save the TRX settings.' }, { status: 500 })

  if (parsed.data.tron_enabled !== undefined) {
    const { data: config, error: configError } = await db.from('app_config').select('withdrawal_rules').eq('id', true).maybeSingle()
    if (configError) return Response.json({ error: 'Unable to load withdrawal rules.' }, { status: 500 })
    const mergedRules = { ...((config?.withdrawal_rules ?? {}) as Record<string, unknown>), tronEnabled: parsed.data.tron_enabled }
    const { error: rulesError } = await db.from('app_config').update({ withdrawal_rules: mergedRules }).eq('id', true)
    if (rulesError) return Response.json({ error: 'Unable to update the TRX withdrawals switch.' }, { status: 500 })
    await writeAudit(db, 'update_withdrawal_rules', 'app_config', null, { fingerprint, tron_enabled: parsed.data.tron_enabled })
  }

  await writeAudit(db, 'update_tron_settings', 'tron_payout_settings', null, { fingerprint, fields: Object.keys(changed) })

  const saved = await loadTronSettings(db)
  const tronEnabled = await readRulesEnabled(db)
  return Response.json({ settings: saved ? serializeSettings(saved) : null, tron_enabled: tronEnabled })
}
