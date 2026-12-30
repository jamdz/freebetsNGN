import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { queueNotification } from '@/lib/notifications'
import { deviationBps, formatTrx, MAX_PAYOUT_SUN, quoteSunForNaira, toWholeBigInt } from '@/lib/tron/amount'
import { canUseTronNetwork, getTronNetwork, type TronNetwork } from './config'
import { broadcastTronTransaction, createTrxTransferTransaction, getTronTransactionInfo, type TronTransactionInfo } from './rpc'
import { getBalanceSun } from './client'
import { estimateTrxTransferCost } from './fees'
import { getPublicWallet, signTronTransactionWithWallet } from './wallet'
import { deviationThresholdBps, loadTronSettings, type TronPayoutSettings } from './settings'
import { resolveTronRate, type ResolvedTronRate } from './rate'
import { adminUpdateWithdrawalParams } from '@/lib/tron/withdrawal-rpc'

type Db = ReturnType<typeof createAdminClient>

type PayoutItemStatus = 'awaiting_approval' | 'manual_review' | 'approved' | 'sending' | 'sent' | 'failed' | 'cancelled'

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
  | { ok: false; code: string; error: string; trxSun?: string }

const STALE_BROADCAST_MS = 120_000
const STALE_CLAIM_MS = 60_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const nowIso = () => new Date().toISOString()
const shortError = (message: string) => message.replace(/\s+/g, ' ').trim().slice(0, 300)

function actorIsValid(actor: string) {
  return actor.trim().slice(0, 120) || 'admin'
}

async function loadItem(db: Db, withdrawalId: string): Promise<PayoutItem | null> {
  const { data, error } = await db.from('tron_payout_items').select('*').eq('withdrawal_id', withdrawalId).maybeSingle()
  if (error || !data) return null
  return data as unknown as PayoutItem
}

async function updateItem(db: Db, withdrawalId: string, patch: Partial<PayoutItem> & { status?: PayoutItemStatus }) {
  const { error } = await db.from('tron_payout_items').update({ ...patch, updated_at: nowIso() }).eq('withdrawal_id', withdrawalId)
  if (error) console.error('[tron-payout] item update failed', { withdrawalId, message: error.message })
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

/** Preview of what a withdrawal would pay at the current effective rate. Used by the request API. */
export function quoteEstimate(amountNaira: bigint, rate: ResolvedTronRate): bigint {
  return quoteSunForNaira(amountNaira, rate.ngnPerTrxMicro)
}

export { quoteRateFields }

async function failChainAttempt(db: Db, withdrawalId: string, userId: string, actor: string, reason: string): Promise<void> {
  await updateItem(db, withdrawalId, { status: 'failed', last_error: shortError(reason), signed_tx: null, txid: null })
  await adminWithdrawalAction(db, withdrawalId, 'fail', actor)
  await queueNotification('withdrawal_tron_failed', userId, { reason: 'Payout could not be completed' })
}

async function finalizeSent(db: Db, withdrawal: WithdrawalRow, item: PayoutItem, txid: string, trxSun: bigint, info: TronTransactionInfo | null, actor: string): Promise<TronSendResult> {
  const sent = await adminWithdrawalAction(db, withdrawal.id, 'mark_sent', actor, txid)
  if (!sent.ok) {
    await updateItem(db, withdrawal.id, { last_error: shortError(sent.error ?? 'Unable to record the sent status') })
    return { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), confirmed: Boolean(info), message: 'Transaction is on the TRON network; the withdrawal status is still being finalized.' }
  }
  await updateItem(db, withdrawal.id, {
    status: 'sent',
    txid,
    sent_at: item.sent_at ?? nowIso(),
    fee_sun: info && typeof info.fee === 'number' ? info.fee : item.fee_sun,
    last_error: null,
  })
  await queueNotification('withdrawal_tron_sent', withdrawal.user_id, { amount: `${formatTrx(trxSun)} TRX`, reference: txid })
  return { ok: true, status: 'sent', txid, trxSun: trxSun.toString(), confirmed: Boolean(info) }
}

async function reconcileSending(db: Db, network: TronNetwork, withdrawal: WithdrawalRow, item: PayoutItem, actor: string): Promise<TronSendResult> {
  const txid = item.txid
  const trxSun = toWholeBigInt(item.final_trx_sun) ?? toWholeBigInt(item.estimate_trx_sun) ?? 0n

  if (!txid) {
    const lastAttempt = item.last_attempt_at ? Date.parse(item.last_attempt_at) : 0
    if (Number.isFinite(lastAttempt) && Date.now() - lastAttempt < STALE_CLAIM_MS) {
      return { ok: true, status: 'processing', message: 'This payout is already being processed.' }
    }
    // The previous attempt stopped before it built a transaction, so nothing can be on the network.
    await updateItem(db, withdrawal.id, { status: 'approved', last_error: item.last_error })
    if (withdrawal.method !== 'tron') return { ok: false, code: 'not_tron', error: 'This withdrawal is not a TRX payout.' }
    return await sendTronPayout(withdrawal.id, { actor, db })
  }

  if (withdrawal.status === 'sent') {
    await updateItem(db, withdrawal.id, { status: 'sent', sent_at: item.sent_at ?? nowIso(), last_error: null })
    return { ok: true, status: 'sent', txid, trxSun: trxSun.toString() }
  }

  let info: TronTransactionInfo | null = null
  try {
    info = await getTronTransactionInfo(network, txid)
  } catch (error) {
    return { ok: false, code: 'node_unavailable', error: shortError(error instanceof Error ? error.message : 'Unable to reach the TRON node') }
  }

  if (info) {
    const result = info.receipt?.result
    if (typeof result === 'string' && result !== 'SUCCESS') {
      await failChainAttempt(db, withdrawal.id, withdrawal.user_id, actor, `Transaction failed on chain (${result})`)
      return { ok: false, code: 'chain_failed', error: `The TRON network rejected the transaction (${result}). The withdrawal was marked failed.` }
    }
    return await finalizeSent(db, withdrawal, item, txid, trxSun, info, actor)
  }

  const lastAttempt = item.last_attempt_at ? Date.parse(item.last_attempt_at) : 0
  if (Number.isFinite(lastAttempt) && Date.now() - lastAttempt < STALE_BROADCAST_MS) {
    return { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'Broadcast submitted; waiting for confirmation.' }
  }

  const signedTx = item.signed_tx as Parameters<typeof broadcastTronTransaction>[1] | null
  if (!signedTx) {
    return { ok: false, code: 'needs_review', error: 'This payout has a transaction id but no stored signed transaction. Check the explorer before sending again.' }
  }

  await updateItem(db, withdrawal.id, { attempt_count: (item.attempt_count ?? 0) + 1, last_attempt_at: nowIso() })
  let rebroadcast: Awaited<ReturnType<typeof broadcastTronTransaction>> | null = null
  try {
    rebroadcast = await broadcastTronTransaction(network, signedTx)
  } catch {
    return { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'Rebroadcast could not be confirmed; try again shortly.' }
  }
  if (!rebroadcast.ok && !rebroadcast.duplicate) {
    await failChainAttempt(db, withdrawal.id, withdrawal.user_id, actor, rebroadcast.message ?? rebroadcast.code ?? 'Broadcast rejected')
    return { ok: false, code: 'broadcast_failed', error: `The TRON node rejected the transaction: ${rebroadcast.message ?? rebroadcast.code ?? 'unknown error'}` }
  }
  const confirmedInfo = await getTronTransactionInfo(network, txid).catch(() => null)
  if (confirmedInfo) {
    const result = confirmedInfo.receipt?.result
    if (typeof result === 'string' && result !== 'SUCCESS') {
      await failChainAttempt(db, withdrawal.id, withdrawal.user_id, actor, `Transaction failed on chain (${result})`)
      return { ok: false, code: 'chain_failed', error: `The TRON network rejected the transaction (${result}). The withdrawal was marked failed.` }
    }
    return await finalizeSent(db, withdrawal, item, txid, trxSun, confirmedInfo, actor)
  }
  return { ok: true, status: 'processing', txid, trxSun: trxSun.toString(), message: 'Rebroadcast submitted; waiting for confirmation.' }
}

/**
 * Sends one TRX payout. Safe to call repeatedly: the signed transaction is persisted before
 * broadcast and reused verbatim on retries, so the same txID can never be paid twice.
 */
export async function sendTronPayout(withdrawalId: string, options: { actor: string; db?: Db }): Promise<TronSendResult> {
  const db = options.db ?? createAdminClient()
  const actor = options.actor

  let network: TronNetwork
  try {
    network = getTronNetwork()
  } catch {
    return { ok: false, code: 'config', error: 'TRON network is not configured correctly.' }
  }
  if (!canUseTronNetwork(network)) {
    return { ok: false, code: 'network_blocked', error: 'Mainnet TRX payouts are only allowed in Vercel Production.' }
  }

  const { data: withdrawalData, error: withdrawalError } = await db
    .from('withdrawals')
    .select('id,user_id,method,amount_naira,status,reference')
    .eq('id', withdrawalId)
    .maybeSingle()
  if (withdrawalError) return { ok: false, code: 'db', error: 'Unable to load the withdrawal.' }
  const withdrawal = withdrawalData as WithdrawalRow | null
  if (!withdrawal) return { ok: false, code: 'not_found', error: 'Withdrawal not found.' }
  if (withdrawal.method !== 'tron') return { ok: false, code: 'not_tron', error: 'This withdrawal is not a TRX payout.' }

  let item = await loadItem(db, withdrawalId)
  if (!item) return { ok: false, code: 'no_item', error: 'TRX payout details are missing for this withdrawal. Apply the TRON migration first.' }
  if (item.network !== network) {
    return { ok: false, code: 'network_mismatch', error: `This payout was requested for ${item.network}, but this deployment pays on ${network}.` }
  }

  if (item.status === 'sent' || withdrawal.status === 'sent') {
    if (item.status !== 'sent') await updateItem(db, withdrawalId, { status: 'sent', sent_at: item.sent_at ?? nowIso() })
    return { ok: true, status: 'sent', txid: item.txid ?? withdrawal.reference ?? undefined }
  }
  if (item.status === 'sending') return await reconcileSending(db, network, withdrawal, item, actor)

  const amountNaira = toWholeBigInt(withdrawal.amount_naira)
  if (!amountNaira || amountNaira <= 0n) return { ok: false, code: 'bad_amount', error: 'The withdrawal amount is invalid.' }

  if (withdrawal.status === 'failed') {
    if (item.status !== 'failed') return { ok: false, code: 'bad_status', error: 'This withdrawal is not in a sendable state.' }
    const retried = await adminWithdrawalAction(db, withdrawalId, 'retry', actor)
    if (!retried.ok) return { ok: false, code: 'bad_status', error: retried.error ?? 'Only failed withdrawals can be retried.' }
    withdrawal.status = 'approved'
  }

  if (withdrawal.status !== 'approved' && withdrawal.status !== 'processing') {
    return { ok: false, code: 'bad_status', error: withdrawal.status === 'on_hold' ? 'This withdrawal is on hold. Remove the hold before sending TRX.' : 'Approve the withdrawal before sending TRX.' }
  }
  if (item.status === 'manual_review') return { ok: false, code: 'manual_review', error: 'This payout needs manual review before it can be sent.' }
  if (item.status === 'awaiting_approval') return { ok: false, code: 'bad_status', error: 'Approve the withdrawal before sending TRX.' }
  if (item.status === 'cancelled') return { ok: false, code: 'bad_status', error: 'This payout was cancelled.' }

  const settings: TronPayoutSettings | null = await loadTronSettings(db)
  if (!settings) return { ok: false, code: 'config', error: 'TRX payout settings are not available. Apply the wallet vault migration first.' }
  if (settings.paused) return { ok: false, code: 'paused', error: 'TRX payouts are paused. Turn off the kill switch in TRX Payouts before sending.' }

  // Claim the item so two admins (or an admin and a batch) can never build competing transactions.
  const claim = await db
    .from('tron_payout_items')
    .update({ status: 'sending', attempt_count: (item.attempt_count ?? 0) + 1, last_attempt_at: nowIso(), last_error: null, updated_at: nowIso() })
    .eq('withdrawal_id', withdrawalId)
    .in('status', ['approved', 'failed'])
    .select('*')
    .maybeSingle()
  if (claim.error) return { ok: false, code: 'db', error: 'Unable to lock this payout for sending.' }
  if (!claim.data) {
    const latest = await loadItem(db, withdrawalId)
    if (latest?.status === 'sending') return await reconcileSending(db, network, withdrawal, latest, actor)
    if (latest?.status === 'sent') return { ok: true, status: 'sent', txid: latest.txid ?? undefined }
    return { ok: false, code: 'in_progress', error: 'This payout changed state. Refresh and try again.' }
  }
  item = claim.data as unknown as PayoutItem

  const release = async (status: PayoutItemStatus, patch: Partial<PayoutItem> & { last_error?: string | null }) => {
    await updateItem(db, withdrawalId, { ...patch, status })
  }

  const estimateSun = toWholeBigInt(item.estimate_trx_sun) ?? 0n
  const resolved = await resolveTronRate(db, settings, { allowFetch: true })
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
  const moved = !item.rate_override_approved && estimateSun > 0n && deviationBps(estimateSun, finalSun) > deviationThresholdBps(settings)
  if (moved) {
    await release('manual_review', { ...finalRatePatch, review_reason: 'rate_deviation', last_error: 'Rate moved beyond the allowed deviation' })
    return { ok: false, code: 'rate_deviation', trxSun: finalSun.toString(), error: 'The TRX rate moved beyond the allowed deviation. Confirm the new quote in manual review before sending.' }
  }

  const wallet = await getPublicWallet(db)
  if (!wallet.configured || !wallet.address) {
    await release('approved', { ...finalRatePatch, last_error: 'Payout wallet is not configured' })
    return { ok: false, code: 'wallet_missing', error: 'The TRON payout wallet is not configured.' }
  }
  if (wallet.network !== network) {
    await release('approved', { ...finalRatePatch, last_error: 'Payout wallet network mismatch' })
    return { ok: false, code: 'wallet_network', error: `The saved payout wallet is for ${wallet.network}, but this deployment pays on ${network}.` }
  }

  let balance: bigint
  try {
    balance = await getBalanceSun(network, wallet.address)
  } catch (error) {
    await release('approved', { ...finalRatePatch, last_error: shortError(error instanceof Error ? error.message : 'TRON node unavailable') })
    return { ok: false, code: 'node_unavailable', error: 'The TRON node is unavailable right now. Try again shortly.' }
  }

  let unsigned: Awaited<ReturnType<typeof createTrxTransferTransaction>>
  try {
    unsigned = await createTrxTransferTransaction(network, wallet.address, item.address, finalSun)
  } catch (error) {
    await release('approved', { ...finalRatePatch, last_error: shortError(error instanceof Error ? error.message : 'Unable to build the transaction') })
    return { ok: false, code: 'build_failed', error: 'Unable to build the TRX transaction. Try again shortly.' }
  }

  // Chain fees come from live chain parameters; the buffer is an admin setting.
  let feeReserveSun = 0n
  try {
    const cost = await estimateTrxTransferCost({ network, toAddress: item.address, serializedTxHex: unsigned.raw_data_hex })
    feeReserveSun = cost.totalFeeSun
  } catch (error) {
    await release('approved', { ...finalRatePatch, last_error: shortError(error instanceof Error ? error.message : 'Unable to read chain fees') })
    return { ok: false, code: 'fees_unavailable', error: 'Unable to read TRON network fees right now. Try again shortly.' }
  }
  const requiredSun = finalSun + feeReserveSun + (toWholeBigInt(settings.fee_buffer_sun) ?? 0n)
  if (balance < requiredSun) {
    await release('approved', { ...finalRatePatch, last_error: 'Payout wallet balance cannot cover amount, fees and buffer' })
    return { ok: false, code: 'insufficient_balance', error: `The payout wallet needs ${formatTrx(requiredSun)} TRX (amount + chain fees + fee buffer) but holds ${formatTrx(balance)} TRX.` }
  }

  // The vault key is decrypted inside the signer only; it never reaches this scope.
  const signed = await signTronTransactionWithWallet(db, { network, unsigned })
  if (!signed.ok) {
    await release('approved', { ...finalRatePatch, last_error: shortError(signed.error) })
    return { ok: false, code: signed.code, error: signed.error }
  }
  const signedTx = { txID: unsigned.txID, raw_data: unsigned.raw_data, raw_data_hex: unsigned.raw_data_hex, signature: [signed.signature], visible: true }

  if (withdrawal.status === 'approved') {
    const processing = await adminWithdrawalAction(db, withdrawalId, 'processing', actor)
    if (!processing.ok) {
      await release('approved', { ...finalRatePatch, last_error: shortError(processing.error ?? 'Unable to start processing') })
      return { ok: false, code: 'bad_status', error: processing.error ?? 'Unable to move the withdrawal to processing.' }
    }
    withdrawal.status = 'processing'
  }

  // Persist the exact signed transaction before broadcast so any retry reuses the same txID.
  await updateItem(db, withdrawalId, { ...finalRatePatch, final_trx_sun: finalSun.toString(), txid: unsigned.txID, signed_tx: signedTx as unknown as Record<string, unknown>, last_error: null })

  let broadcast: Awaited<ReturnType<typeof broadcastTronTransaction>>
  try {
    broadcast = await broadcastTronTransaction(network, signedTx)
  } catch (error) {
    await updateItem(db, withdrawalId, { last_error: shortError(error instanceof Error ? error.message : 'Broadcast outcome unknown') })
    return { ok: true, status: 'processing', txid: unsigned.txID, trxSun: finalSun.toString(), message: 'Broadcast status is uncertain; run Check status in a moment.' }
  }

  if (!broadcast.ok && !broadcast.duplicate) {
    const reason = broadcast.message ?? broadcast.code ?? 'Broadcast rejected'
    await failChainAttempt(db, withdrawalId, withdrawal.user_id, actor, reason)
    return { ok: false, code: 'broadcast_failed', error: `The TRON node rejected the transaction: ${reason}` }
  }

  let info: TronTransactionInfo | null = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    info = await getTronTransactionInfo(network, unsigned.txID).catch(() => null)
    if (info) break
    await sleep(1_200)
  }
  if (info) {
    const result = info.receipt?.result
    if (typeof result === 'string' && result !== 'SUCCESS') {
      await failChainAttempt(db, withdrawalId, withdrawal.user_id, actor, `Transaction failed on chain (${result})`)
      return { ok: false, code: 'chain_failed', error: `The TRON network rejected the transaction (${result}). The withdrawal was marked failed.` }
    }
  }
  item = { ...item, txid: unsigned.txID, final_trx_sun: finalSun.toString() }
  return await finalizeSent(db, withdrawal, item, unsigned.txID, finalSun, info, actor)
}

export type TronBatchResult = {
  attempted: number
  sent: number
  processing: number
  failed: number
  results: Array<{ withdrawalId: string; ok: boolean; status?: string; code?: string; error?: string; txid?: string }>
}

/**
 * Sends approved payouts and reconciles stale broadcasts. Used by the cron job and the admin
 * "run batch" button. With includeApproved=false it only reconciles in-flight broadcasts.
 */
export async function processTronBatch(options: { actor: string; limit?: number; db?: Db; includeApproved?: boolean }): Promise<TronBatchResult> {
  const db = options.db ?? createAdminClient()
  const summary: TronBatchResult = { attempted: 0, sent: 0, processing: 0, failed: 0, results: [] }

  let network: TronNetwork
  try {
    network = getTronNetwork()
  } catch {
    return summary
  }
  if (!canUseTronNetwork(network)) return summary

  const settings = await loadTronSettings(db)
  if (!settings) return summary
  const limit = Math.min(100, Math.max(1, options.limit ?? settings.batch_max_items))
  // The kill switch also stops batch sends; stale broadcasts are still reconciled.
  const includeApproved = options.includeApproved !== false && !settings.paused

  let sendIds: string[] = []
  if (includeApproved) {
    const { data: approvedItems, error: approvedError } = await db
      .from('tron_payout_items')
      .select('withdrawal_id')
      .eq('status', 'approved')
      .eq('network', network)
      .order('created_at', { ascending: true })
      .limit(limit)
    if (approvedError) console.error('[tron-batch] approved items read failed', { message: approvedError.message })

    const candidateIds = (approvedItems ?? []).map((row) => row.withdrawal_id as string)
    if (candidateIds.length) {
      const { data: approvedWithdrawals, error: withdrawalsError } = await db
        .from('withdrawals')
        .select('id')
        .in('id', candidateIds)
        .eq('method', 'tron')
        .eq('status', 'approved')
      if (withdrawalsError) console.error('[tron-batch] withdrawals read failed', { message: withdrawalsError.message })
      const allowed = new Set((approvedWithdrawals ?? []).map((row) => row.id as string))
      sendIds = candidateIds.filter((id) => allowed.has(id))
    }
  }

  const staleCutoff = new Date(Date.now() - STALE_BROADCAST_MS).toISOString()
  const { data: staleItems, error: staleError } = await db
    .from('tron_payout_items')
    .select('withdrawal_id')
    .eq('status', 'sending')
    .eq('network', network)
    .lt('last_attempt_at', staleCutoff)
    .order('last_attempt_at', { ascending: true })
    .limit(Math.max(1, limit - sendIds.length))
  if (staleError) console.error('[tron-batch] stale items read failed', { message: staleError.message })

  const ids = [...new Set([...sendIds, ...(staleItems ?? []).map((row) => row.withdrawal_id as string)])]
  for (const withdrawalId of ids) {
    const result = await sendTronPayout(withdrawalId, { actor: options.actor, db })
    summary.attempted += 1
    if (result.ok) {
      if (result.status === 'sent') summary.sent += 1
      else summary.processing += 1
    } else {
      summary.failed += 1
    }
    summary.results.push({ withdrawalId, ok: result.ok, status: result.ok ? result.status : undefined, code: result.ok ? undefined : result.code, error: result.ok ? undefined : result.error, txid: result.ok ? result.txid : undefined })
  }
  return summary
}
