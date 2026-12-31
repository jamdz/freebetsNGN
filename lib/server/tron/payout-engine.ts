import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import type { TronNetwork } from './config'
import type { TronPayoutSettings } from './settings'
import { deviationThresholdBps } from './settings'
import type { ResolvedTronRate } from './rate'
import type { TronSignedTransaction, TronTransactionInfo, TronUnsignedTransaction } from './rpc'
import type { PublicTronWallet } from './wallet'
import { deviationBps, formatTrx, MAX_PAYOUT_SUN, quoteSunForNaira, toWholeBigInt } from '@/lib/tron/amount'
import { evaluateTronCaps, lagosDayStartIso } from '@/lib/tron/payout-rules'
import {
  balanceCoversPayout,
  isConfirmedFailure,
  isConfirmedSuccess,
  isSignedTxExpired,
  MAX_AUTO_SEND_ATTEMPTS,
  mayReplaceTransaction,
  retryCapReached,
} from '@/lib/tron/payout-execution'
import { adminUpdateWithdrawalParams } from '@/lib/tron/withdrawal-rpc'
import { MAX_BULK_APPROVE } from '@/lib/tron/constants'

type Db = ReturnType<typeof createAdminClient>

export type PayoutItemStatus = 'awaiting_approval' | 'manual_review' | 'approved' | 'sending' | 'sent' | 'failed' | 'cancelled'

type WithdrawalRow = {
  id: string
  user_id: string
  method: string
  amount_naira: number | string
  status: string
  reference: string | null
}

type PayoutItem = {
  id: string
  withdrawal_id: string
  user_id: string
  network: TronNetwork
  address: string
  is_new_address: boolean
  status: PayoutItemStatus
  review_reason: string | null
  rate_override_approved: boolean
  estimate_trx_sun: number | string
  quote_ngn_per_trx_micro: number | string | null
  quote_usd_per_trx_micro: number | string | null
  quote_rate_source: string | null
  quote_rate_at: string | null
  final_trx_sun: number | string | null
  final_ngn_per_trx_micro: number | string | null
  final_usd_per_trx_micro: number | string | null
  final_rate_source: string | null
  final_rate_at: string | null
  txid: string | null
  signed_tx: Record<string, unknown> | null
  attempt_count: number
  last_error: string | null
  last_attempt_at: string | null
  fee_sun: number | string | null
  sent_at: string | null
  created_at: string
}

export type TronSendResult =
  | { ok: true; status: 'sent' | 'processing'; txid?: string; trxSun?: string; confirmed?: boolean; message?: string }
  | { ok: false; code: string; error: string; trxSun?: string; txid?: string }

export type TronBatchResult = {
  attempted: number
  sent: number
  processing: number
  failed: number
  results: Array<{ withdrawalId: string; ok: boolean; status?: string; code?: string; error?: string; txid?: string }>
}

/**
 * Everything that touches the network or the vault is injected, so the engine can be tested
 * with a fake chain and a fake vault. The paid-only wiring lives in payout.ts.
 */
export type PayoutEngineDeps = {
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** Logs carry only item ids, txids and error codes. Never log wallets, keys or signatures. */
  log: (event: string, info: Record<string, unknown>) => void
  getNetwork: () => TronNetwork
  canUseNetwork: (network: TronNetwork) => boolean
  loadSettings: () => Promise<TronPayoutSettings | null>
  resolveRate: (settings: TronPayoutSettings, allowFetch: boolean) => Promise<{ rate: ResolvedTronRate } | { error: string }>
  getWallet: () => Promise<PublicTronWallet>
  sign: (input: { network: TronNetwork; unsigned: TronUnsignedTransaction }) => Promise<{ ok: true; signature: string } | { ok: false; code: string; error: string }>
  getBalanceSun: (network: TronNetwork, address: string) => Promise<bigint>
  createTransfer: (input: { network: TronNetwork; owner: string; to: string; amountSun: bigint }) => Promise<TronUnsignedTransaction>
  estimateChainFeeSun: (input: { network: TronNetwork; to: string; serializedTxHex: string }) => Promise<bigint>
  broadcast: (network: TronNetwork, signed: TronSignedTransaction) => Promise<{ ok: boolean; duplicate: boolean; code?: string; message?: string; txid?: string }>
  getTxInfo: (network: TronNetwork, txid: string) => Promise<TronTransactionInfo | null>
  notify: (event: string, userId: string, payload: Record<string, unknown>) => Promise<void>
}

const STALE_BROADCAST_MS = 120_000
const STALE_CLAIM_MS = 60_000
// TRON produces a block about every 3s, so a broadcast usually needs more than one look-up
// before its receipt exists. Poll a little longer so most sends finalize as 'sent' immediately.
const CONFIRM_POLLS = 4
const CONFIRM_POLL_MS = 2_000

const nowIso = (deps: PayoutEngineDeps) => new Date(deps.now()).toISOString()
const shortError = (message: string) => message.replace(/\s+/g, ' ').trim().slice(0, 300)

function actorIsValid(actor: string) {
  return actor.trim().slice(0, 120) || 'admin'
}

function rateFields(rate: ResolvedTronRate) {
  return {
    final_ngn_per_trx_micro: Number(rate.ngnPerTrxMicro),
    final_usd_per_trx_micro: Number(rate.usdPerTrxMicro),
    final_rate_source: rate.source,
    final_rate_at: rate.at,
  }
}

function quoteRateFields(rate: ResolvedTronRate) {
  return {
    quote_ngn_per_trx_micro: Number(rate.ngnPerTrxMicro),
    quote_usd_per_trx_micro: Number(rate.usdPerTrxMicro),
    quote_rate_source: rate.source,
    quote_rate_at: rate.at,
  }
}

export { quoteRateFields }

/** Preview of what a withdrawal would pay at the current effective rate. Used by the request API. */
export function quoteEstimate(amountNaira: bigint, rate: ResolvedTronRate): bigint {
  return quoteSunForNaira(amountNaira, rate.ngnPerTrxMicro)
}

async function loadWithdrawal(db: Db, withdrawalId: string): Promise<{ withdrawal: WithdrawalRow | null; error: string | null }> {
  const { data, error } = await db
    .from('withdrawals')
    .select('id,user_id,method,amount_naira,status,reference')
    .eq('id', withdrawalId)
    .maybeSingle()
  if (error) return { withdrawal: null, error: 'Unable to load the withdrawal.' }
  return { withdrawal: (data as WithdrawalRow | null) ?? null, error: null }
}

async function loadItem(db: Db, withdrawalId: string): Promise<PayoutItem | null> {
  const { data, error } = await db.from('tron_payout_items').select('*').eq('withdrawal_id', withdrawalId).maybeSingle()
  if (error || !data) return null
  return data as unknown as PayoutItem
}

async function updateItem(db: Db, deps: PayoutEngineDeps, withdrawalId: string, patch: Partial<PayoutItem> & { status?: PayoutItemStatus }) {
  const { error } = await db.from('tron_payout_items').update({ ...patch, updated_at: nowIso(deps) }).eq('withdrawal_id', withdrawalId)
  if (error) deps.log('tron_payout_item_update_failed', { withdrawalId, code: 'db_update_failed' })
}

type WithdrawalAction = 'approve' | 'processing' | 'mark_sent' | 'fail' | 'hold' | 'retry' | 'reject'

async function adminWithdrawalAction(db: Db, withdrawalId: string, action: WithdrawalAction, actor: string, reference: string | null = null): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await db.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({
    withdrawalId,
    action,
    reference,
    reason: null,
    admin: actorIsValid(actor),
  }))
  if (error) return { ok: false, error: error.message }
  const payload = (Array.isArray(data) ? data[0] : data) as { error?: string } | null
  if (payload?.error) return { ok: false, error: payload.error }
  return { ok: true }
}

async function isAddressBlocklisted(db: Db, address: string): Promise<boolean> {
  const { data, error } = await db.from('tron_blocked_addresses').select('address').eq('address', address).maybeSingle()
  if (error) return true
  return Boolean(data)
}

type TodayTotals = { userToday: bigint; globalToday: bigint }

async function loadTodayTotals(db: Db, userId: string, currentWithdrawalId: string, sinceIso: string): Promise<TodayTotals | { error: string }> {
  const { data, error } = await db
    .from('withdrawals')
    .select('id,user_id,amount_naira,status')
    .eq('method', 'tron')
    .gte('created_at', sinceIso)
  if (error) return { error: 'Unable to re-check the TRX payout caps.' }
  let userToday = 0n
  let globalToday = 0n
  for (const row of (data ?? []) as Array<{ id: string; user_id: string; amount_naira: number | string | null; status: string }>) {
    if (row.status === 'rejected' || row.id === currentWithdrawalId) continue
    const amount = toWholeBigInt(row.amount_naira) ?? 0n
    globalToday += amount
    if (row.user_id === userId) userToday += amount
  }
  return { userToday, globalToday }
}

async function recheckCaps(db: Db, deps: PayoutEngineDeps, settings: TronPayoutSettings, withdrawal: WithdrawalRow, amountNaira: bigint): Promise<{ ok: true } | { ok: false; error: string }> {
  const totals = await loadTodayTotals(db, withdrawal.user_id, withdrawal.id, lagosDayStartIso(new Date(deps.now())))
  if ('error' in totals) return { ok: false, error: totals.error }
  const verdict = evaluateTronCaps({
    amountNaira,
    maxPerWithdrawalNgn: toWholeBigInt(settings.max_per_withdrawal_ngn),
    perUserDailyNgn: toWholeBigInt(settings.per_user_daily_ngn),
    globalDailyNgn: toWholeBigInt(settings.global_daily_ngn),
    userTodayNaira: totals.userToday,
    globalTodayNaira: totals.globalToday,
  })
  return verdict.ok ? { ok: true } : { ok: false, error: verdict.error }
}

/** Calls the existing 'fail' RPC (which refunds) and verifies the withdrawal really ended up failed. */
async function recordFailure(db: Db, withdrawalId: string, actor: string): Promise<boolean> {
  const failed = await adminWithdrawalAction(db, withdrawalId, 'fail', actor)
  if (!failed.ok) return false
  const { withdrawal, error } = await loadWithdrawal(db, withdrawalId)
  if (error || !withdrawal) return false
  return withdrawal.status === 'failed'
}

type FailParams = {
  db: Db
  deps: PayoutEngineDeps
  withdrawal: WithdrawalRow
  actor: string
  code: string
  error: string
  txid: string | null
  /** keepTx keeps the txid + signed transaction so no second transaction can be built before it expires. */
  keepTx: boolean
  extraPatch?: Partial<PayoutItem>
}

/**
 * Permanent failure: item → failed, existing 'fail' semantics (refund) and refund verification.
 * Returns a failure result; when the refund could not be verified the code says so.
 */
async function failPayout(params: FailParams): Promise<TronSendResult> {
  const { db, deps, withdrawal, actor, code, error, txid, keepTx, extraPatch } = params
  const patch: Partial<PayoutItem> & { status?: PayoutItemStatus } = {
    ...extraPatch,
    status: 'failed',
    last_error: shortError(error),
  }
  if (!keepTx) {
    patch.txid = null
    patch.signed_tx = null
  }
  await updateItem(db, deps, withdrawal.id, patch)

  const refunded = await recordFailure(db, withdrawal.id, actor)
  if (refunded) {
    await deps.notify('withdrawal_tron_failed', withdrawal.user_id, { reason: 'Payout could not be completed' })
  }
  deps.log(refunded ? 'tron_payout_failed' : 'tron_payout_refund_unverified', {
    withdrawalId: withdrawal.id,
    txid,
    code: refunded ? code : 'refund_unverified',
  })
  if (!refunded) {
    return { ok: false, code: 'refund_unverified', error: 'The payout failed but the withdrawal refund could not be verified. Check the withdrawal before retrying.' }
  }
  return { ok: false, code, error }
}

async function finalizeSent(
  db: Db,
  deps: PayoutEngineDeps,
  withdrawal: WithdrawalRow,
  item: PayoutItem,
  txid: string,
  trxSun: bigint,
  info: TronTransactionInfo | null,
  actor: string,
): Promise<TronSendResult> {
  const sent = await adminWithdrawalAction(db, withdrawal.id, 'mark_sent', actor, txid)
  if (!sent.ok) {
    // The transaction is on chain but the withdrawal is not marked yet: keep the item in flight so
    // the next reconciliation tries mark_sent again and never builds a second transaction.
    await updateItem(db, deps, withdrawal.id, { status: 'sending', txid, last_error: shortError(sent.error ?? 'Unable to record the sent status') })
    deps.log('tron_payout_mark_sent_failed', { withdrawalId: withdrawal.id, txid, code: 'mark_sent_failed' })
    return {
      ok: true,
      status: 'processing',
      txid,
      trxSun: trxSun.toString(),
      confirmed: true,
      message: 'Transaction is confirmed on the TRON network; the withdrawal status is still being finalized.',
    }
  }
  await updateItem(db, deps, withdrawal.id, {
    status: 'sent',
    txid,
    sent_at: item.sent_at ?? nowIso(deps),
    fee_sun: info && typeof info.fee === 'number' ? info.fee : item.fee_sun,
    last_error: null,
  })
  await deps.notify('tron_withdrawal_sent', withdrawal.user_id, { amount: `${formatTrx(trxSun)} TRX`, reference: txid })
  deps.log('tron_payout_sent', { withdrawalId: withdrawal.id, txid })
  return { ok: true, status: 'sent', txid, trxSun: trxSun.toString(), confirmed: true }
}

async function pollForReceipt(deps: PayoutEngineDeps, network: TronNetwork, txid: string): Promise<TronTransactionInfo | null> {
  let info: TronTransactionInfo | null = null
  for (let attempt = 0; attempt < CONFIRM_POLLS; attempt += 1) {
    info = await deps.getTxInfo(network, txid).catch(() => null)
    if (info) return info
    if (attempt < CONFIRM_POLLS - 1) await deps.sleep(CONFIRM_POLL_MS)
  }
  return info
}

type ReconcileOutcome = { kind: 'result'; result: TronSendResult } | { kind: 'replace'; item: PayoutItem }

/**
 * Any item that already has a txid goes through here first. It only ever looks up, re-broadcasts
 * the exact stored signed transaction, or finalizes it. It never builds a new transaction; when
 * the stored one is expired AND confirmed absent it clears the txid so the caller may build a
 * fresh one (or, for the batch path, the next run will).
 */
async function reconcileTransaction(params: {
  db: Db
  deps: PayoutEngineDeps
  network: TronNetwork
  withdrawal: WithdrawalRow
  item: PayoutItem
  actor: string
}): Promise<ReconcileOutcome> {
  const { db, deps, network, withdrawal, item, actor } = params
  const txid = item.txid as string
  const trxSun = toWholeBigInt(item.final_trx_sun) ?? toWholeBigInt(item.estimate_trx_sun) ?? 0n
  const now = deps.now()

  let info: TronTransactionInfo | null
  try {
    info = await deps.getTxInfo(network, txid)
  } catch {
    return { kind: 'result', result: { ok: false, code: 'node_unavailable', error: 'Unable to reach the TRON node to check this transaction. Try again shortly.' } }
  }

  if (info) {
    if (isConfirmedFailure(info)) {
      const result = info.receipt?.result ?? 'FAILED'
      const failed = await failPayout({
        db, deps, withdrawal, actor,
        code: 'chain_failed',
        error: `The TRON network rejected the transaction (${result}). The withdrawal was marked failed.`,
        txid,
        keepTx: false,
      })
      return { kind: 'result', result: failed }
    }
    if (isConfirmedSuccess(info)) {
      return { kind: 'result', result: await finalizeSent(db, deps, withdrawal, item, txid, trxSun, info, actor) }
    }
    // Present but not yet mined: fall through to the pending logic.
  }

  const lastAttempt = item.last_attempt_at ? Date.parse(item.last_attempt_at) : 0
  const recentAttempt = Number.isFinite(lastAttempt) && now - lastAttempt < STALE_BROADCAST_MS
  const expired = isSignedTxExpired(item.signed_tx, now)

  if (item.status === 'sending') {
    if (recentAttempt && !expired) {
      return { kind: 'result', result: { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'Broadcast submitted; waiting for confirmation.' } }
    }
    if (expired) {
      // Expired AND confirmed absent (the lookup above returned nothing) → permanent failure + refund.
      const failed = await failPayout({
        db, deps, withdrawal, actor,
        code: 'tx_expired',
        error: 'The transaction expired before it was confirmed. The withdrawal was marked failed.',
        txid,
        keepTx: false,
      })
      return { kind: 'result', result: failed }
    }
    const signedTx = item.signed_tx as unknown as TronSignedTransaction | null
    if (!signedTx) {
      return { kind: 'result', result: { ok: false, code: 'needs_review', error: 'This payout has a transaction id but no stored signed transaction. Check the explorer before sending again.' } }
    }
    // Not expired: re-broadcasting the same signed transaction keeps the same txID. Never a new transaction.
    await updateItem(db, deps, withdrawal.id, { attempt_count: (item.attempt_count ?? 0) + 1, last_attempt_at: nowIso(deps) })
    let rebroadcast: Awaited<ReturnType<PayoutEngineDeps['broadcast']>>
    try {
      rebroadcast = await deps.broadcast(network, signedTx)
    } catch {
      await updateItem(db, deps, withdrawal.id, { last_error: 'Broadcast outcome unknown; waiting for the transaction to appear on chain.' })
      return { kind: 'result', result: { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'Rebroadcast could not be confirmed; try again shortly.' } }
    }
    if (!rebroadcast.ok && !rebroadcast.duplicate) {
      // The node refused it and it is not on chain. Do not refund on a refusal alone: it stays in
      // flight until it is provably expired, then the expired branch above fails and refunds it.
      await updateItem(db, deps, withdrawal.id, { last_error: shortError(rebroadcast.message ?? rebroadcast.code ?? 'Broadcast rejected') })
      deps.log('tron_payout_rebroadcast_rejected', { withdrawalId: withdrawal.id, txid, code: rebroadcast.code ?? 'rejected' })
      return { kind: 'result', result: { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'The transaction was not accepted yet; it stays pending until it expires.' } }
    }
    const confirmed = await pollForReceipt(deps, network, txid)
    if (confirmed) {
      if (isConfirmedFailure(confirmed)) {
        const failed = await failPayout({
          db, deps, withdrawal, actor,
          code: 'chain_failed',
          error: `The TRON network rejected the transaction (${confirmed.receipt?.result ?? 'FAILED'}). The withdrawal was marked failed.`,
          txid,
          keepTx: false,
        })
        return { kind: 'result', result: failed }
      }
      if (isConfirmedSuccess(confirmed)) {
        return { kind: 'result', result: await finalizeSent(db, deps, withdrawal, item, txid, trxSun, confirmed, actor) }
      }
    }
    return { kind: 'result', result: { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'Rebroadcast submitted; waiting for confirmation.' } }
  }

  // Item is failed (or another non-sending state) but still carries a txid from an earlier attempt.
  if (!expired) {
    return { kind: 'result', result: { ok: false, code: 'awaiting_expiry', error: 'The previous transaction has not expired yet. Wait for it to expire and try again.', trxSun: trxSun.toString() } }
  }
  if (!mayReplaceTransaction({ signedTx: item.signed_tx, nowMs: now, confirmedAbsent: true })) {
    return { kind: 'result', result: { ok: false, code: 'tx_unproven', error: 'The previous transaction cannot be proven expired. Check the explorer before sending again.' } }
  }
  // Expired AND confirmed absent → it can never land, so the old txid is cleared for a fresh transaction.
  await updateItem(db, deps, withdrawal.id, {
    status: 'approved',
    txid: null,
    signed_tx: null,
    final_trx_sun: null,
    last_error: 'The previous transaction expired before it was confirmed',
  })
  deps.log('tron_payout_tx_expired', { withdrawalId: withdrawal.id, txid, code: 'tx_expired' })
  return { kind: 'replace', item: { ...item, status: 'approved', txid: null, signed_tx: null, final_trx_sun: null } }
}

/**
 * processItem: sends one payout, or reconciles one that already has a transaction.
 * Safe to call repeatedly and concurrently: the claim is a conditional UPDATE and the signed
 * transaction is persisted before it is broadcast.
 */
export async function processTronPayoutItem(input: {
  db: Db
  withdrawalId: string
  actor: string
  deps: PayoutEngineDeps
  /** manual=true is an admin TOTP-confirmed send; it ignores the automatic retry cap. */
  manual?: boolean
}): Promise<TronSendResult> {
  const { db, deps, actor } = input
  const manual = input.manual === true
  const withdrawalId = input.withdrawalId

  let network: TronNetwork
  try {
    network = deps.getNetwork()
  } catch {
    return { ok: false, code: 'config', error: 'TRON network is not configured correctly.' }
  }
  if (!deps.canUseNetwork(network)) {
    return { ok: false, code: 'network_blocked', error: 'Mainnet TRX payouts are only allowed in Vercel Production.' }
  }

  const loaded = await loadWithdrawal(db, withdrawalId)
  if (loaded.error) return { ok: false, code: 'db', error: loaded.error }
  const withdrawal = loaded.withdrawal
  if (!withdrawal) return { ok: false, code: 'not_found', error: 'Withdrawal not found.' }
  if (withdrawal.method !== 'tron') return { ok: false, code: 'not_tron', error: 'This withdrawal is not a TRX payout.' }

  let item = await loadItem(db, withdrawalId)
  if (!item) return { ok: false, code: 'no_item', error: 'TRX payout details are missing for this withdrawal. Apply the TRON migration first.' }
  if (item.network !== network) {
    return { ok: false, code: 'network_mismatch', error: `This payout was requested for ${item.network}, but this deployment pays on ${network}.` }
  }

  if (item.status === 'sent' || withdrawal.status === 'sent') {
    if (item.status !== 'sent') await updateItem(db, deps, withdrawalId, { status: 'sent', sent_at: item.sent_at ?? nowIso(deps) })
    return { ok: true, status: 'sent', txid: item.txid ?? withdrawal.reference ?? undefined }
  }
  if (item.status === 'cancelled' || withdrawal.status === 'rejected') {
    return { ok: false, code: 'bad_status', error: 'This payout was rejected.' }
  }

  // An item that already has a txid must be checked on chain before anything else can happen.
  if (item.txid) {
    const outcome = await reconcileTransaction({ db, deps, network, withdrawal, item, actor })
    if (outcome.kind === 'result') return outcome.result
    item = outcome.item
  }

  const amountNaira = toWholeBigInt(withdrawal.amount_naira)
  if (!amountNaira || amountNaira <= 0n) return { ok: false, code: 'bad_amount', error: 'The withdrawal amount is invalid.' }

  // A refunded withdrawal has to be reopened with the existing retry action before it can be paid.
  if (withdrawal.status === 'failed') {
    const retried = await adminWithdrawalAction(db, withdrawalId, 'retry', actor)
    if (!retried.ok) return { ok: false, code: 'bad_status', error: retried.error ?? 'Only failed withdrawals can be retried.' }
    withdrawal.status = 'approved'
  }
  if (withdrawal.status !== 'approved' && withdrawal.status !== 'processing') {
    return {
      ok: false,
      code: 'bad_status',
      error: withdrawal.status === 'on_hold' ? 'This withdrawal is on hold. Remove the hold before sending TRX.' : 'Approve the withdrawal before sending TRX.',
    }
  }
  if (item.status === 'manual_review') return { ok: false, code: 'manual_review', error: 'This payout needs manual review before it can be sent.' }
  if (item.status === 'awaiting_approval') return { ok: false, code: 'bad_status', error: 'Approve the withdrawal before sending TRX.' }
  if (item.status === 'sending') {
    // Claimed by a worker that never recorded a transaction. Only take over once the claim is stale.
    const lastAttempt = item.last_attempt_at ? Date.parse(item.last_attempt_at) : 0
    if (Number.isFinite(lastAttempt) && deps.now() - lastAttempt < STALE_CLAIM_MS) {
      return { ok: true, status: 'processing', message: 'This payout is already being processed.' }
    }
    await updateItem(db, deps, withdrawalId, { status: 'approved' })
    item = { ...item, status: 'approved' }
  }
  if (item.status !== 'approved' && item.status !== 'failed') {
    return { ok: false, code: 'bad_status', error: 'This withdrawal is not in a sendable state.' }
  }

  // ---- Preconditions (cheap ones first) --------------------------------------------------
  const settings = await deps.loadSettings()
  if (!settings) return { ok: false, code: 'config', error: 'TRX payout settings are not available. Apply the wallet vault migration first.' }
  if (settings.paused) return { ok: false, code: 'paused', error: 'TRX payouts are paused. Turn off the kill switch in TRX Payouts before sending.' }

  if (retryCapReached(item.attempt_count, manual)) {
    await updateItem(db, deps, withdrawalId, { last_error: `Automatic retry limit (${MAX_AUTO_SEND_ATTEMPTS}) reached. Send it manually from TRX Payouts.` })
    return { ok: false, code: 'retry_cap', error: `Automatic retry limit (${MAX_AUTO_SEND_ATTEMPTS}) reached. A manual send is required.` }
  }

  let wallet: PublicTronWallet
  try {
    wallet = await deps.getWallet()
  } catch {
    return { ok: false, code: 'wallet_missing', error: 'Unable to load the TRON payout wallet.' }
  }
  if (!wallet.configured || !wallet.address || !wallet.key_set) {
    await updateItem(db, deps, withdrawalId, { last_error: 'Payout wallet or key is not configured' })
    return { ok: false, code: 'wallet_missing', error: 'The TRON payout wallet is not configured.' }
  }
  if (wallet.network !== network) {
    await updateItem(db, deps, withdrawalId, { last_error: 'Payout wallet network mismatch' })
    return { ok: false, code: 'wallet_network', error: `The saved payout wallet is for ${wallet.network}, but this deployment pays on ${network}.` }
  }

  if (await isAddressBlocklisted(db, item.address)) {
    await updateItem(db, deps, withdrawalId, {
      status: 'manual_review',
      review_reason: 'address_blocked',
      last_error: 'Wallet address is on the TRX blocklist',
    })
    return { ok: false, code: 'address_blocked', error: 'This wallet address is on the blocklist and cannot be paid. The payout was moved to manual review.' }
  }

  const caps = await recheckCaps(db, deps, settings, withdrawal, amountNaira)
  if (!caps.ok) {
    await updateItem(db, deps, withdrawalId, { last_error: shortError(caps.error) })
    return { ok: false, code: 'cap_exceeded', error: `${caps.error} The payout stays approved and was not sent.` }
  }

  // ---- Atomic claim ----------------------------------------------------------------------
  const claim = await db
    .from('tron_payout_items')
    .update({ status: 'sending', attempt_count: (item.attempt_count ?? 0) + 1, last_attempt_at: nowIso(deps), last_error: null, updated_at: nowIso(deps) })
    .eq('withdrawal_id', withdrawalId)
    .in('status', ['approved', 'failed'])
    .select('*')
    .maybeSingle()
  if (claim.error) return { ok: false, code: 'db', error: 'Unable to lock this payout for sending.' }
  if (!claim.data) {
    const latest = await loadItem(db, withdrawalId)
    if (latest?.status === 'sending' && latest.txid) {
      const outcome = await reconcileTransaction({ db, deps, network, withdrawal, item: latest, actor })
      if (outcome.kind === 'result') return outcome.result
      return { ok: false, code: 'in_progress', error: 'This payout changed state. Refresh and try again.' }
    }
    if (latest?.status === 'sent') return { ok: true, status: 'sent', txid: latest.txid ?? undefined }
    return { ok: false, code: 'in_progress', error: 'This payout changed state. Refresh and try again.' }
  }
  item = claim.data as unknown as PayoutItem

  const release = async (status: PayoutItemStatus, patch: Partial<PayoutItem> & { last_error?: string | null }) => {
    await updateItem(db, deps, withdrawalId, { ...patch, status })
  }

  // ---- Final amount at send time ---------------------------------------------------------
  const estimateSun = toWholeBigInt(item.estimate_trx_sun) ?? 0n
  const resolved = await deps.resolveRate(settings, true)
  if ('error' in resolved) {
    await release('manual_review', { review_reason: 'rate_unavailable', last_error: resolved.error })
    return { ok: false, code: 'rate_unavailable', error: `${resolved.error}. The payout was moved to manual review.` }
  }
  const rate = resolved.rate
  let finalSun: bigint
  try {
    finalSun = quoteSunForNaira(amountNaira, rate.ngnPerTrxMicro)
  } catch {
    await release('manual_review', { review_reason: 'rate_unavailable', last_error: 'Unable to compute the TRX amount' })
    return { ok: false, code: 'rate_unavailable', error: 'Unable to compute the TRX amount. The payout was moved to manual review.' }
  }
  if (finalSun <= 0n || finalSun > MAX_PAYOUT_SUN) {
    await release('manual_review', { review_reason: 'amount_out_of_range', last_error: 'TRX amount is outside the allowed range' })
    return { ok: false, code: 'amount_out_of_range', error: 'The TRX amount is outside the allowed range. The payout was moved to manual review.' }
  }
  const finalRatePatch: Partial<PayoutItem> = { ...rateFields(rate), final_trx_sun: finalSun.toString() }
  const deviates = !item.rate_override_approved && estimateSun > 0n && deviationBps(estimateSun, finalSun) > deviationThresholdBps(settings)
  if (deviates) {
    await release('manual_review', { ...finalRatePatch, review_reason: 'rate_deviation', last_error: 'Rate moved beyond the allowed deviation' })
    return { ok: false, code: 'rate_deviation', trxSun: finalSun.toString(), error: 'The TRX rate moved beyond the allowed deviation. Confirm the new quote in manual review before sending.' }
  }

  // ---- Build, price and fund the transaction --------------------------------------------
  let unsigned: TronUnsignedTransaction
  try {
    unsigned = await deps.createTransfer({ network, owner: wallet.address, to: item.address, amountSun: finalSun })
  } catch {
    await release('approved', { ...finalRatePatch, last_error: 'Unable to build the TRX transaction' })
    return { ok: false, code: 'build_failed', error: 'Unable to build the TRX transaction. Try again shortly.' }
  }

  let chainFeeSun: bigint
  try {
    chainFeeSun = await deps.estimateChainFeeSun({ network, to: item.address, serializedTxHex: unsigned.raw_data_hex })
  } catch {
    await release('approved', { ...finalRatePatch, last_error: 'Unable to read TRON network fees' })
    return { ok: false, code: 'fees_unavailable', error: 'Unable to read TRON network fees right now. Try again shortly.' }
  }

  let balance: bigint
  try {
    balance = await deps.getBalanceSun(network, wallet.address)
  } catch {
    await release('approved', { ...finalRatePatch, last_error: 'The TRON node is unavailable' })
    return { ok: false, code: 'node_unavailable', error: 'The TRON node is unavailable right now. Try again shortly.' }
  }

  const bufferSun = toWholeBigInt(settings.fee_buffer_sun) ?? 0n
  if (!balanceCoversPayout({ balanceSun: balance, amountSun: finalSun, chainFeeSun, bufferSun })) {
    const requiredSun = finalSun + chainFeeSun + bufferSun
    await release('approved', { ...finalRatePatch, last_error: 'Payout wallet balance cannot cover amount, fees and buffer' })
    return { ok: false, code: 'insufficient_balance', error: `The payout wallet needs ${formatTrx(requiredSun)} TRX (amount + chain fees + fee buffer) but holds ${formatTrx(balance)} TRX.` }
  }

  // Re-read the kill switch right before signing: an admin may have paused payouts mid-batch.
  const gate = await deps.loadSettings()
  if (!gate || gate.paused) {
    await release('approved', { ...finalRatePatch, last_error: 'TRX payouts were paused before this payout was signed' })
    return { ok: false, code: 'paused', error: 'TRX payouts are paused. Turn off the kill switch in TRX Payouts before sending.' }
  }

  // The vault key is decrypted inside the signer only; it never reaches this scope.
  const signed = await deps.sign({ network, unsigned })
  if (!signed.ok) {
    await release('approved', { ...finalRatePatch, last_error: shortError(signed.error) })
    return { ok: false, code: signed.code, error: signed.error }
  }
  const signedTx: TronSignedTransaction = { txID: unsigned.txID, raw_data: unsigned.raw_data, raw_data_hex: unsigned.raw_data_hex, signature: [signed.signature], visible: true }

  if (withdrawal.status === 'approved') {
    const processing = await adminWithdrawalAction(db, withdrawalId, 'processing', actor)
    if (!processing.ok) {
      await release('approved', { ...finalRatePatch, last_error: shortError(processing.error ?? 'Unable to start processing') })
      return { ok: false, code: 'bad_status', error: processing.error ?? 'Unable to move the withdrawal to processing.' }
    }
    withdrawal.status = 'processing'
  }

  // Persist the exact signed transaction BEFORE broadcasting so any retry finds and reuses it.
  await updateItem(db, deps, withdrawalId, {
    ...finalRatePatch,
    final_trx_sun: finalSun.toString(),
    txid: unsigned.txID,
    signed_tx: signedTx as unknown as Record<string, unknown>,
    last_error: null,
  })

  let broadcast: Awaited<ReturnType<PayoutEngineDeps['broadcast']>>
  try {
    broadcast = await deps.broadcast(network, signedTx)
  } catch {
    await updateItem(db, deps, withdrawalId, { last_error: 'Broadcast outcome unknown; waiting for the transaction to appear on chain.' })
    return { ok: true, status: 'processing', txid: unsigned.txID, trxSun: finalSun.toString(), message: 'Broadcast status is uncertain; run Check status in a moment.' }
  }

  if (!broadcast.ok && !broadcast.duplicate) {
    const reason = broadcast.message ?? broadcast.code ?? 'Broadcast rejected'
    // Keep the txid so no second transaction can be built; it fails and refunds once provably expired.
    await updateItem(db, deps, withdrawalId, { last_error: shortError(`The TRON node rejected the transaction: ${reason}`) })
    deps.log('tron_payout_broadcast_rejected', { withdrawalId, txid: unsigned.txID, code: broadcast.code ?? 'broadcast_rejected' })
    return { ok: false, code: 'broadcast_failed', txid: unsigned.txID, error: `The TRON node rejected the transaction: ${reason}` }
  }

  const info = await pollForReceipt(deps, network, unsigned.txID)
  if (info) {
    if (isConfirmedFailure(info)) {
      return await failPayout({
        db, deps, withdrawal, actor,
        code: 'chain_failed',
        error: `The TRON network rejected the transaction (${info.receipt?.result ?? 'FAILED'}). The withdrawal was marked failed.`,
        txid: unsigned.txID,
        keepTx: false,
      })
    }
    if (isConfirmedSuccess(info)) {
      return await finalizeSent(db, deps, withdrawal, { ...item, txid: unsigned.txID, final_trx_sun: finalSun.toString() }, unsigned.txID, finalSun, info, actor)
    }
  }
  return { ok: true, status: 'processing', txid: unsigned.txID, trxSun: finalSun.toString(), message: 'Broadcast submitted; waiting for confirmation.' }
}

/**
 * Batch: sends approved payouts and reconciles in-flight/stale ones. The kill switch is re-read
 * before EVERY item, so pausing mid-batch stops the remaining sends immediately.
 */
export async function processTronBatch(options: {
  db: Db
  deps: PayoutEngineDeps
  actor: string
  limit?: number
  includeApproved?: boolean
}): Promise<TronBatchResult> {
  const { db, deps } = options
  const summary: TronBatchResult = { attempted: 0, sent: 0, processing: 0, failed: 0, results: [] }

  let network: TronNetwork
  try {
    network = deps.getNetwork()
  } catch {
    return summary
  }
  if (!deps.canUseNetwork(network)) return summary

  const settings = await deps.loadSettings()
  if (!settings) return summary
  const limit = Math.min(100, Math.max(1, options.limit ?? settings.batch_max_items))
  const includeApproved = options.includeApproved !== false && !settings.paused

  const sendIds: string[] = []
  if (includeApproved) {
    const { data: approvedItems, error: approvedError } = await db
      .from('tron_payout_items')
      .select('withdrawal_id')
      .eq('status', 'approved')
      .eq('network', network)
      .lt('attempt_count', MAX_AUTO_SEND_ATTEMPTS)
      .order('created_at', { ascending: true })
      .limit(limit)
    if (approvedError) deps.log('tron_batch_read_failed', { code: 'approved_items' })

    const candidateIds = ((approvedItems ?? []) as Array<{ withdrawal_id: string }>).map((row) => row.withdrawal_id)
    if (candidateIds.length) {
      const { data: approvedWithdrawals, error: withdrawalsError } = await db
        .from('withdrawals')
        .select('id')
        .in('id', candidateIds)
        .eq('method', 'tron')
        .eq('status', 'approved')
      if (withdrawalsError) deps.log('tron_batch_read_failed', { code: 'approved_withdrawals' })
      const allowed = new Set(((approvedWithdrawals ?? []) as Array<{ id: string }>).map((row) => row.id))
      for (const id of candidateIds) if (allowed.has(id)) sendIds.push(id)
    }
  }

  const staleCutoff = new Date(deps.now() - STALE_BROADCAST_MS).toISOString()
  const { data: staleItems, error: staleError } = await db
    .from('tron_payout_items')
    .select('withdrawal_id')
    .eq('status', 'sending')
    .eq('network', network)
    .lt('last_attempt_at', staleCutoff)
    .order('last_attempt_at', { ascending: true })
    .limit(Math.max(1, limit - sendIds.length))
  if (staleError) deps.log('tron_batch_read_failed', { code: 'stale_items' })

  const ids = [...new Set([...sendIds, ...((staleItems ?? []) as Array<{ withdrawal_id: string }>).map((row) => row.withdrawal_id)])].slice(0, MAX_BULK_APPROVE)

  for (const withdrawalId of ids) {
    const gate = await deps.loadSettings()
    if (!gate || gate.paused) break
    const result = await processTronPayoutItem({ db, deps, withdrawalId, actor: options.actor, manual: false })
    summary.attempted += 1
    if (result.ok) {
      if (result.status === 'sent') summary.sent += 1
      else summary.processing += 1
    } else {
      summary.failed += 1
    }
    summary.results.push({
      withdrawalId,
      ok: result.ok,
      status: result.ok ? result.status : undefined,
      code: result.ok ? undefined : result.code,
      error: result.ok ? undefined : result.error,
      txid: result.ok ? result.txid : undefined,
    })
  }
  return summary
}
