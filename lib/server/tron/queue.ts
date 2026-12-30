import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import { toWholeBigInt } from '@/lib/tron/amount'
import { adminUpdateWithdrawalParams } from '@/lib/tron/withdrawal-rpc'
import { MAX_BULK_APPROVE, normalizeRejectReason } from '@/lib/tron/withdrawal-input'

type Db = ReturnType<typeof createAdminClient>

export { MAX_BULK_APPROVE }

export type TronQueueSuccess = {
  withdrawalId: string
  userId: string | null
  reference: string | null
  amountNaira: number | null
  address: string | null
  isNewAddress: boolean
  trxSun: string | null
}

export type TronQueueResult =
  | { ok: true; data: TronQueueSuccess }
  | { ok: false; status: number; error: string; code?: string }

type WithdrawalLite = {
  id: string
  user_id: string | null
  method: string
  status: string
  amount_naira: number | string | null
  reference: string | null
}

type ItemLite = {
  withdrawal_id: string
  user_id: string
  status: string
  address: string
  is_new_address: boolean
  estimate_trx_sun: number | string | null
}

const APPROVABLE_ITEM_STATUSES = ['awaiting_approval', 'manual_review']

function amountToNumber(value: number | string | null): number | null {
  const whole = toWholeBigInt(value)
  if (whole === null) return null
  return Number(whole)
}

function successFrom(withdrawal: WithdrawalLite, item: ItemLite): TronQueueSuccess {
  return {
    withdrawalId: withdrawal.id,
    userId: withdrawal.user_id,
    reference: withdrawal.reference,
    amountNaira: amountToNumber(withdrawal.amount_naira),
    address: item.address ?? null,
    isNewAddress: Boolean(item.is_new_address),
    trxSun: item.estimate_trx_sun !== null && item.estimate_trx_sun !== undefined ? String(item.estimate_trx_sun) : null,
  }
}

async function loadPair(db: Db, withdrawalId: string): Promise<
  | { ok: true; withdrawal: WithdrawalLite; item: ItemLite }
  | { ok: false; status: number; error: string }
> {
  const [withdrawalResult, itemResult] = await Promise.all([
    db.from('withdrawals').select('id,user_id,method,status,amount_naira,reference').eq('id', withdrawalId).maybeSingle(),
    db.from('tron_payout_items').select('withdrawal_id,user_id,status,address,is_new_address,estimate_trx_sun').eq('withdrawal_id', withdrawalId).maybeSingle(),
  ])
  if (withdrawalResult.error || itemResult.error) return { ok: false, status: 500, error: 'Unable to load this TRX payout.' }
  if (!withdrawalResult.data) return { ok: false, status: 404, error: 'Withdrawal not found.' }
  const withdrawal = withdrawalResult.data as WithdrawalLite
  if (withdrawal.method !== 'tron') return { ok: false, status: 400, error: 'This withdrawal is not a TRX payout.' }
  if (!itemResult.data) return { ok: false, status: 409, error: 'TRX payout details are missing for this withdrawal.' }
  return { ok: true, withdrawal, item: itemResult.data as ItemLite }
}

function rpcFailure({ data, error }: { data: unknown; error: { message?: string } | null }): string | null {
  if (error) return error.message || 'The withdrawal could not be updated.'
  const payload = (Array.isArray(data) ? data[0] : data) as { error?: string } | null
  return payload?.error ?? null
}

/**
 * Approves one TRX payout: the item moves to 'approved' only, and the existing withdrawal
 * RPC moves the withdrawal to 'approved'. The item update is a conditional claim, so a second
 * approve (or two admins racing) cannot approve the same payout twice.
 */
export async function approveTronPayout(db: Db, withdrawalId: string, actor: string): Promise<TronQueueResult> {
  const pair = await loadPair(db, withdrawalId)
  if (!pair.ok) return pair
  const { withdrawal, item } = pair

  if (item.status === 'approved') return { ok: false, status: 409, error: 'This payout is already approved.', code: 'already_approved' }
  if (!APPROVABLE_ITEM_STATUSES.includes(item.status)) {
    return { ok: false, status: 409, error: 'This payout cannot be approved in its current state.' }
  }
  if (!['pending', 'on_hold', 'approved'].includes(withdrawal.status)) {
    return { ok: false, status: 409, error: 'This withdrawal can no longer be approved.' }
  }

  const now = new Date().toISOString()
  const previousStatus = item.status
  const claim = await db
    .from('tron_payout_items')
    .update({ status: 'approved', review_resolved_at: now, review_resolved_by: actor, updated_at: now })
    .eq('withdrawal_id', withdrawalId)
    .in('status', APPROVABLE_ITEM_STATUSES)
    .select('withdrawal_id')
    .maybeSingle()
  if (claim.error) return { ok: false, status: 500, error: 'Unable to approve this payout.' }
  if (!claim.data) {
    const latest = await db.from('tron_payout_items').select('status').eq('withdrawal_id', withdrawalId).maybeSingle()
    if (latest.data?.status === 'approved') return { ok: false, status: 409, error: 'This payout is already approved.', code: 'already_approved' }
    return { ok: false, status: 409, error: 'This payout changed state. Refresh and try again.' }
  }

  if (withdrawal.status !== 'approved') {
    const res = await db.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({
      withdrawalId,
      action: 'approve',
      reference: null,
      reason: null,
      admin: actor,
    }))
    const failure = rpcFailure(res)
    if (failure) {
      await db
        .from('tron_payout_items')
        .update({ status: previousStatus, review_resolved_at: null, review_resolved_by: null, updated_at: new Date().toISOString() })
        .eq('withdrawal_id', withdrawalId)
        .eq('status', 'approved')
      return { ok: false, status: 409, error: failure }
    }
    withdrawal.status = 'approved'
  }

  return { ok: true, data: successFrom(withdrawal, item) }
}

/**
 * Rejects one TRX payout and returns the money to the user's balance through the existing
 * admin_update_withdrawal RPC (action 'reject'). The item is claimed to 'cancelled' first, so a
 * repeated or concurrent reject cannot refund twice.
 */
export async function rejectTronPayout(db: Db, withdrawalId: string, rawReason: unknown, actor: string): Promise<TronQueueResult> {
  const reasonCheck = normalizeRejectReason(rawReason)
  if (!reasonCheck.ok) return { ok: false, status: 400, error: reasonCheck.error }
  const reason = reasonCheck.reason

  const pair = await loadPair(db, withdrawalId)
  if (!pair.ok) return pair
  const { withdrawal, item } = pair

  if (item.status === 'cancelled' || withdrawal.status === 'rejected') {
    return { ok: false, status: 409, error: 'This withdrawal was already rejected.', code: 'already_rejected' }
  }
  if (item.status === 'sent' || item.status === 'sending' || withdrawal.status === 'sent') {
    return { ok: false, status: 409, error: 'This payout was already sent and cannot be rejected.' }
  }
  if (!['awaiting_approval', 'manual_review', 'approved'].includes(item.status)) {
    return { ok: false, status: 409, error: 'This payout cannot be rejected in its current state.' }
  }

  const now = new Date().toISOString()
  const previousStatus = item.status
  const claim = await db
    .from('tron_payout_items')
    .update({ status: 'cancelled', review_resolved_at: now, review_resolved_by: actor, updated_at: now })
    .eq('withdrawal_id', withdrawalId)
    .in('status', ['awaiting_approval', 'manual_review', 'approved'])
    .select('withdrawal_id')
    .maybeSingle()
  if (claim.error) return { ok: false, status: 500, error: 'Unable to reject this payout.' }
  if (!claim.data) {
    const latest = await db.from('tron_payout_items').select('status').eq('withdrawal_id', withdrawalId).maybeSingle()
    if (latest.data?.status === 'cancelled') return { ok: false, status: 409, error: 'This withdrawal was already rejected.', code: 'already_rejected' }
    return { ok: false, status: 409, error: 'This payout changed state. Refresh and try again.' }
  }

  const res = await db.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({
    withdrawalId,
    action: 'reject',
    reference: null,
    reason,
    admin: actor,
  }))
  const failure = rpcFailure(res)
  if (failure) {
    await db
      .from('tron_payout_items')
      .update({ status: previousStatus, review_resolved_at: null, review_resolved_by: null, updated_at: new Date().toISOString() })
      .eq('withdrawal_id', withdrawalId)
      .eq('status', 'cancelled')
    return { ok: false, status: 409, error: failure }
  }
  withdrawal.status = 'rejected'

  return { ok: true, data: successFrom(withdrawal, item) }
}

/** Adds the payout's address to the TRON blocklist used by new requests. */
export async function blockTronPayoutAddress(db: Db, withdrawalId: string, rawReason: unknown, actor: string): Promise<TronQueueResult> {
  const pair = await loadPair(db, withdrawalId)
  if (!pair.ok) return pair
  const { withdrawal, item } = pair
  const address = item.address
  if (!address) return { ok: false, status: 409, error: 'This payout has no wallet address.' }

  const reason = typeof rawReason === 'string' ? rawReason.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  const { error } = await db
    .from('tron_blocked_addresses')
    .upsert({ address, reason: reason || 'Blocked from TRX payout queue', created_by: actor }, { onConflict: 'address' })
  if (error) return { ok: false, status: 500, error: 'Unable to block this address.' }

  return { ok: true, data: successFrom(withdrawal, item) }
}

export type TronBulkApproveResult =
  | { ok: true; approved: TronQueueSuccess[]; failed: Array<{ withdrawalId: string; error: string }> }
  | { ok: false; status: number; error: string }

/** Approves up to MAX_BULK_APPROVE payouts sequentially; each one uses the single-item claim. */
export async function bulkApproveTronPayouts(db: Db, ids: unknown, actor: string): Promise<TronBulkApproveResult> {
  if (!Array.isArray(ids) || ids.length === 0) return { ok: false, status: 400, error: 'Select at least one payout to approve.' }
  if (ids.some((id) => typeof id !== 'string' || id.trim() === '')) return { ok: false, status: 400, error: 'Select valid payouts to approve.' }
  const unique = [...new Set(ids as string[])]
  if (unique.length > MAX_BULK_APPROVE) {
    return { ok: false, status: 400, error: `You can approve at most ${MAX_BULK_APPROVE} payouts at once.` }
  }

  const approved: TronQueueSuccess[] = []
  const failed: Array<{ withdrawalId: string; error: string }> = []
  for (const withdrawalId of unique) {
    const result = await approveTronPayout(db, withdrawalId, actor)
    if (result.ok) approved.push(result.data)
    else failed.push({ withdrawalId, error: result.error })
  }
  return { ok: true, approved, failed }
}
