import 'server-only'
import { verify } from 'otplib'
import type { TronNetwork } from './config'

export const TOTP_NOT_ENROLLED_MESSAGE = 'Two-factor authentication is not enrolled for this admin. Set up an authenticator app under Security before changing TRX payout settings.'

export type AdminWriteVerdict = { ok: true } | { ok: false; status: number; code: string; error: string }

export async function verifyAdminTotp(secret: string, code: string | null | undefined): Promise<boolean> {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return false
  try {
    return (await verify({ secret, token: code.trim(), digits: 6, period: 30, epochTolerance: 30 })).valid
  } catch {
    return false
  }
}

/** Every TRX admin write needs a fresh admin password AND a valid TOTP code from an enrolled admin. */
export async function evaluateAdminWrite(check: {
  password_ok: boolean
  totp_enrolled: boolean
  totp_secret: string | null
  totp_code?: string | null
}): Promise<AdminWriteVerdict> {
  if (!check.password_ok) return { ok: false, status: 403, code: 'password_required', error: 'Fresh admin password required' }
  if (!check.totp_enrolled) return { ok: false, status: 403, code: 'totp_not_enrolled', error: TOTP_NOT_ENROLLED_MESSAGE }
  if (!check.totp_secret) return { ok: false, status: 503, code: 'totp_unavailable', error: 'Two-factor authentication could not be verified right now.' }
  if (!(await verifyAdminTotp(check.totp_secret, check.totp_code))) return { ok: false, status: 403, code: 'totp_invalid', error: 'Invalid authenticator code' }
  return { ok: true }
}

/** Mainnet wallet operations are only allowed on Vercel Production; nile testnet works everywhere. */
export function mainnetWriteBlock(network: TronNetwork, production: boolean): string | null {
  if (network === 'mainnet' && !production) return 'Mainnet wallet operations are only allowed on Production. Switch TRON_NETWORK to nile for previews.'
  return null
}
