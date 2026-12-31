import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminRead } from '@/lib/admin-tron'
import { loadTronSettings } from '@/lib/server/tron/settings'
import { serializeSettings } from '@/lib/server/tron/serialize'

export const runtime = 'nodejs'

// Switching to Manual is instant: the stateful admin session is enough, no password or TOTP.
// Turning automation OFF is always allowed; turning it ON still needs the full AUTOMATE flow.
export async function POST() {
  const auth = await requireTronAdminRead()
  if ('response' in auth) return auth.response

  const db = auth.db
  const current = await loadTronSettings(db)
  if (!current) return Response.json({ error: 'TRX payout settings are not available. Apply the wallet vault migration first.' }, { status: 409 })

  if (current.mode === 'manual' && !current.automation_enabled) {
    return Response.json({ settings: serializeSettings(current), unchanged: true })
  }

  const { error } = await db
    .from('tron_payout_settings')
    .update({ mode: 'manual', automation_enabled: false, updated_at: new Date().toISOString(), updated_by: auth.email })
    .eq('id', true)
  if (error) return Response.json({ error: 'Unable to switch TRX payouts to manual mode.' }, { status: 500 })

  await writeAudit(db, 'update_tron_settings', 'tron_payout_settings', null, { fields: ['mode', 'automation_enabled'], mode: 'manual' })

  const saved = await loadTronSettings(db)
  return Response.json({ settings: saved ? serializeSettings(saved) : null })
}
