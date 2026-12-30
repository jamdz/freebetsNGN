import 'server-only'
import { cookies } from 'next/headers'
import { ADMIN_COOKIE, getAdminEmail, hasStatefulAdminSession, verifyReauthPassword } from '@/lib/admin-auth'
import { requireAdminApi, serviceClient } from '@/lib/admin-api'
import { decryptTotpSecret, securityDb } from '@/lib/admin-security'
import { evaluateAdminWrite, mainnetWriteBlock } from '@/lib/server/tron/guard'
import { canUseTronNetwork, getTronNetwork, isTronProduction, type TronNetwork } from '@/lib/server/tron/config'

type Db = ReturnType<typeof serviceClient>

export const STATEFUL_SESSION_REQUIRED = 'TRX payout tools need a full admin session (database-backed). Preview sessions are not allowed to read or change wallet, rate or payout controls.'

/** TRX admin reads: requireAdminApi + stateful session only (stateless preview cookies are rejected). */
export async function requireTronAdminRead(): Promise<{ db: Db; email: string } | { response: Response }> {
  const auth = await requireAdminApi()
  if ('response' in auth && auth.response) return { response: auth.response }
  if (!(await hasStatefulAdminSession())) {
    return { response: Response.json({ error: STATEFUL_SESSION_REQUIRED, code: 'stateful_session_required' }, { status: 403 }) }
  }
  const email = getAdminEmail((await cookies()).get(ADMIN_COOKIE)?.value)
  if (!email) return { response: Response.json({ error: 'Unauthorized' }, { status: 401 }) }
  return { db: auth.supabase, email }
}

/** TRX admin writes: the read guard plus a fresh admin password and a valid TOTP code. */
export async function requireTronAdminWrite(input: { admin_password: unknown; totp_code: unknown }): Promise<{ db: Db; email: string } | { response: Response }> {
  const read = await requireTronAdminRead()
  if ('response' in read) return read
  const { db, email } = read

  const password = typeof input.admin_password === 'string' ? input.admin_password : ''
  const passwordOk = Boolean(password) && (await verifyReauthPassword(email, password))

  const { data: admin, error } = await securityDb()
    .from('admin_users')
    .select('totp_secret_ciphertext')
    .eq('email', email)
    .eq('is_active', true)
    .maybeSingle()
  if (error) return { response: Response.json({ error: 'Unable to verify two-factor authentication right now.' }, { status: 503 }) }

  const enrolled = Boolean(admin?.totp_secret_ciphertext)
  let secret: string | null = null
  if (enrolled) {
    try { secret = decryptTotpSecret(admin!.totp_secret_ciphertext as string) } catch { secret = null }
  }

  const verdict = await evaluateAdminWrite({
    password_ok: passwordOk,
    totp_enrolled: enrolled,
    totp_secret: secret,
    totp_code: typeof input.totp_code === 'string' ? input.totp_code : null,
  })
  if (!verdict.ok) return { response: Response.json({ error: verdict.error, code: verdict.code }, { status: verdict.status }) }
  return { db, email }
}

/** Current network, refusing mainnet outside Production. */
export function resolveAdminTronNetwork(): { ok: true; network: TronNetwork } | { ok: false; response: Response } {
  try {
    const network = getTronNetwork()
    const blocked = mainnetWriteBlock(network, isTronProduction())
    if (blocked) return { ok: false, response: Response.json({ error: blocked, code: 'mainnet_production_only' }, { status: 403 }) }
    return { ok: true, network }
  } catch {
    return { ok: false, response: Response.json({ error: 'TRON_NETWORK must be "nile" or "mainnet".' }, { status: 500 }) }
  }
}

export function canReadTronNetwork(network: TronNetwork): boolean {
  return canUseTronNetwork(network)
}
