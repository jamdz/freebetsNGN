import { z } from 'zod'
import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminWrite, resolveAdminTronNetwork } from '@/lib/admin-tron'
import { loadTronSettings } from '@/lib/server/tron/settings'
import { refreshTronRate } from '@/lib/server/tron/rate'
import { serializeRate } from '@/lib/server/tron/serialize'
import { getPublicWallet } from '@/lib/server/tron/wallet'

export const runtime = 'nodejs'

const schema = z.object({
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
}).strict()

export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Admin password and authenticator code are required.' }, { status: 400 })

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response
  const net = resolveAdminTronNetwork()
  if (!net.ok) return net.response

  const settings = await loadTronSettings(auth.db)
  if (!settings) return Response.json({ error: 'TRX payout settings are not available. Apply the wallet vault migration first.' }, { status: 409 })
  if (settings.rate_mode !== 'api') {
    return Response.json({ error: 'Rate mode is manual. Switch the rate source to API before refreshing.', code: 'rate_mode_manual' }, { status: 400 })
  }

  const result = await refreshTronRate(auth.db, settings)
  if ('error' in result) return Response.json({ error: result.error }, { status: 502 })

  let fingerprint: string | null = null
  try { fingerprint = (await getPublicWallet(auth.db)).fingerprint } catch { fingerprint = null }
  await writeAudit(auth.db, 'refresh_tron_rate', 'fx_rate_log', null, { fingerprint, source: result.rate.source })

  return Response.json({ rate: serializeRate(result.rate), refreshed_at: new Date().toISOString() })
}
