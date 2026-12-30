// Pure rules shared by the TRX request API, the admin queue and tests.
// Caps are compared in whole naira with bigint so no float math touches limits.

export const NEW_ACCOUNT_DAYS = 7

export type TronCapCode = 'per_withdrawal' | 'per_user_daily' | 'global_daily'

export type TronCapsInput = {
  amountNaira: bigint
  maxPerWithdrawalNgn: bigint | null
  perUserDailyNgn: bigint | null
  globalDailyNgn: bigint | null
  userTodayNaira: bigint
  globalTodayNaira: bigint
}

export type TronCapsResult = { ok: true } | { ok: false; code: TronCapCode; error: string }

export function evaluateTronCaps(input: TronCapsInput): TronCapsResult {
  if (input.amountNaira <= 0n) return { ok: false, code: 'per_withdrawal', error: 'Enter a whole-naira amount.' }

  if (input.maxPerWithdrawalNgn && input.maxPerWithdrawalNgn > 0n && input.amountNaira > input.maxPerWithdrawalNgn) {
    return {
      ok: false,
      code: 'per_withdrawal',
      error: `The most you can withdraw in one TRX payout is \u20a6${input.maxPerWithdrawalNgn.toString()}.`,
    }
  }

  if (input.perUserDailyNgn && input.perUserDailyNgn > 0n && input.userTodayNaira + input.amountNaira > input.perUserDailyNgn) {
    return {
      ok: false,
      code: 'per_user_daily',
      error: `This would pass your daily TRX withdrawal limit of \u20a6${input.perUserDailyNgn.toString()}.`,
    }
  }

  if (input.globalDailyNgn && input.globalDailyNgn > 0n && input.globalTodayNaira + input.amountNaira > input.globalDailyNgn) {
    return { ok: false, code: 'global_daily', error: 'TRX payouts have reached today\u2019s limit. Try again tomorrow.' }
  }

  return { ok: true }
}

/** Start of the current day in Africa/Lagos (UTC+1, no DST) as an ISO timestamp. */
export function lagosDayStartIso(now: Date = new Date()): string {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000)
  return new Date(Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()) - 60 * 60 * 1000).toISOString()
}

/** Accounts younger than NEW_ACCOUNT_DAYS are flagged in the manual queue. */
export function isNewTronAccount(createdAt: unknown, now: Date = new Date()): boolean {
  if (typeof createdAt !== 'string') return false
  const created = Date.parse(createdAt)
  if (!Number.isFinite(created)) return false
  return now.getTime() - created < NEW_ACCOUNT_DAYS * 24 * 60 * 60 * 1000
}
