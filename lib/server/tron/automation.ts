import 'server-only'
import { randomUUID } from 'node:crypto'
import type { createAdminClient } from '@/lib/supabase/admin'
import type { TronNetwork } from './config'
import type { TronPayoutSettings } from './settings'
import type { ResolvedTronRate } from './rate'
import type { PublicTronWallet } from './wallet'
import { processTronPayoutItem, type PayoutEngineDeps, type TronSendResult } from './payout-engine'
import { approveTronPayout } from './queue'
import { toWholeBigInt } from '@/lib/tron/amount'
import { lagosDayStartIso } from '@/lib/tron/payout-rules'
import {
  automaticLaneDisabledReason,
  BREAKER_CONSECUTIVE_FAILURES,
  consecutiveFailuresFromBatches,
  evaluateAutoRules,
  evaluateBreaker,
  isUnexpectedChainCode,
  REQUEST_SPIKE_WINDOW_MINUTES,
  RUN_LOCK_STALE_MINUTES,
  type BreakerReason,
} from '@/lib/tron/payout-automation'

type Db = ReturnType<typeof createAdminClient>

export type AutomationDeps = PayoutEngineDeps & {
  /** Refreshes the API rate at the start of the run; resolves the stored rate in manual mode. */
  refreshRate: (settings: TronPayoutSettings) => Promise<{ rate: ResolvedTronRate } | { error: string }>
  /** Emails ADMIN_EMAIL when the circuit breaker pauses payouts. */
  emailAdmin: (input: { subject: string; text: string }) => Promise<void>
}

export type AutomationRunResult = {
  status: 'completed' | 'skipped'
  reason: string | null
  attempted: number
  sent: number
  processing: number
  failed: number
  heldForReview: number
  totalTrxSun: string
  remainingBalanceSun: string | null
  breaker: { tripped: boolean; reason: BreakerReason | null } | null
  batchId: string | null
}

type WithdrawalLite = {
  id: string
  user_id: string
  method: string
  amount_naira: number | string | null
  status: string
  created_at: string
}

type ItemLite = {
  withdrawal_id: string
  user_id: string
  address: string
  is_new_address: boolean
  status: string
  created_at: string
}

type ProfileLite = { id: string; status: string | null; created_at: string | null }

const STALE_SENDING_MS = 120_000
const LOCK_STALE_MS = RUN_LOCK_STALE_MINUTES * 60_000

function baseResult(status: AutomationRunResult['status'], reason: string | null): AutomationRunResult {
  return {
    status,
    reason,
    attempted: 0,
    sent: 0,
    processing: 0,
    failed: 0,
    heldForReview: 0,
    totalTrxSun: '0',
    remainingBalanceSun: null,
    breaker: null,
    batchId: null,
  }
}

/**
 * One automatic run: refresh the rate, check the circuit breaker, stage the oldest requested
 * payouts that pass the auto rules, and send them through the SAME processTronPayoutItem used
 * by manual sends. A single-row lock makes overlapping runs impossible; leftovers wait for the
 * next run. Disabled states (manual mode, automation off, paused) never stage or send anything.
 */
export async function runTronAutomaticBatch(options: {
  db: Db
  deps: AutomationDeps
  actor: string
  trigger: 'cron' | 'admin'
}): Promise<AutomationRunResult> {
  const { db, deps } = options
  const nowMs = deps.now()

  let network: TronNetwork
  try {
    network = deps.getNetwork()
  } catch {
    return baseResult('skipped', 'config')
  }
  if (!deps.canUseNetwork(network)) return baseResult('skipped', 'network_blocked')

  const settings = await deps.loadSettings()
  if (!settings) return baseResult('skipped', 'not_configured')

  const runId = `${options.trigger}:${randomUUID()}`
  const lock = await acquireRunLock(db, deps, runId)
  if (lock === 'taken') return baseResult('skipped', 'already_running')
  if (lock === 'unavailable') return baseResult('skipped', 'lock_unavailable')

  try {
    const limit = Math.min(100, Math.max(1, Number(settings.batch_max_items) || 1))
    const laneReason = automaticLaneDisabledReason(settings)

    if (laneReason) {
      // Disabled: never stage or send new requests. A stale in-flight broadcast is still
      // reconciled so a transaction that is already on chain can reach its final state.
      const result = baseResult('skipped', laneReason)
      const reconciled = await reconcileStaleSending({ db, deps, network, limit, actor: options.actor })
      result.attempted = reconciled.attempted
      result.sent = reconciled.sent
      result.processing = reconciled.processing
      result.failed = reconciled.failed
      return result
    }

    return await runAutomaticLane({
      db,
      deps,
      settings,
      network,
      limit,
      actor: options.actor,
      trigger: options.trigger,
      startedAt: new Date(nowMs).toISOString(),
    })
  } finally {
    await releaseRunLock(db, deps, runId)
  }
}

async function runAutomaticLane(args: {
  db: Db
  deps: AutomationDeps
  settings: TronPayoutSettings
  network: TronNetwork
  limit: number
  actor: string
  trigger: 'cron' | 'admin'
  startedAt: string
}): Promise<AutomationRunResult> {
  const { db, deps, settings, network, limit, actor, trigger, startedAt } = args
  const result = baseResult('completed', null)
  let totalTrx = 0n

  const finish = async (input: { note: string | null; balanceSun: bigint | null }) => {
    const row = {
      network,
      trigger,
      actor,
      started_at: startedAt,
      finished_at: new Date(deps.now()).toISOString(),
      items: result.attempted,
      sent: result.sent,
      processing: result.processing,
      failed: result.failed,
      held_for_review: result.heldForReview,
      total_trx_sun: totalTrx.toString(),
      remaining_balance_sun: input.balanceSun === null ? null : input.balanceSun.toString(),
      breaker_tripped: result.breaker?.tripped === true,
      breaker_reason: result.breaker?.reason ?? null,
      note: input.note,
    }
    const { data, error } = await db.from('tron_payout_batches').insert(row).select('id').maybeSingle()
    if (error) deps.log('tron_auto_batch_log_failed', { code: 'insert_failed' })
    result.batchId = (data as { id?: string } | null)?.id ?? null
    result.totalTrxSun = totalTrx.toString()
    result.remainingBalanceSun = input.balanceSun === null ? null : input.balanceSun.toString()
    return result
  }

  // Rate is refreshed once at the start of every run; a failed refresh counts as a stale rate.
  const refreshed = await deps.refreshRate(settings)
  const rateFresh = 'rate' in refreshed

  let wallet: PublicTronWallet
  try {
    wallet = await deps.getWallet()
  } catch {
    return await finish({ note: 'wallet_unavailable', balanceSun: null })
  }
  if (!wallet.configured || !wallet.address) {
    return await finish({ note: 'wallet_not_configured', balanceSun: null })
  }

  let balanceSun: bigint | null = null
  try {
    balanceSun = await deps.getBalanceSun(network, wallet.address)
  } catch {
    balanceSun = null
  }

  const requestsLastHour = await countRecentRequests(db, deps.now())
  let failureStreak = await loadConsecutiveFailures(db)

  const precheck = evaluateBreaker({
    consecutiveFailures: failureStreak,
    balanceSun,
    lowTrxAlertSun: toWholeBigInt(settings.low_trx_alert_sun),
    rateFresh,
    requestsLastHour,
    unexpectedChainCodes: balanceSun === null ? ['node_unavailable'] : [],
  })
  if (precheck.tripped) {
    await tripBreaker({ db, deps, actor, reason: precheck.reason, message: precheck.message })
    result.breaker = { tripped: true, reason: precheck.reason }
    deps.log('tron_auto_breaker_tripped', { reason: precheck.reason })
    return await finish({ note: `breaker:${precheck.reason}`, balanceSun })
  }

  const staged = await stageEligibleItems({ db, deps, settings, network, limit, rateFresh })
  result.heldForReview = staged.heldForReview

  let stopped: string | null = null
  for (const target of staged.eligible) {
    // Re-read the settings before EVERY item so a pause (manual or breaker) stops the batch.
    const gate = await deps.loadSettings()
    if (!gate || gate.paused || gate.mode !== 'automatic' || !gate.automation_enabled) {
      stopped = 'disabled_mid_batch'
      break
    }

    const approved = await approveTronPayout(db, target.withdrawalId, actor)
    if (!approved.ok) {
      deps.log('tron_auto_approve_failed', { withdrawalId: target.withdrawalId })
      continue
    }

    let send: TronSendResult
    try {
      send = await processTronPayoutItem({ db, deps, withdrawalId: target.withdrawalId, actor, manual: false })
    } catch {
      send = { ok: false, code: 'chain_error', error: 'Unexpected error while sending the payout.' }
    }

    result.attempted += 1
    if (send.ok) {
      if (send.status === 'sent') {
        result.sent += 1
        totalTrx += toWholeBigInt(send.trxSun ?? '0') ?? 0n
        failureStreak = 0
      } else {
        result.processing += 1
      }
      continue
    }

    result.failed += 1
    failureStreak += 1
    const unexpected = isUnexpectedChainCode(send.code)
    if (unexpected || failureStreak >= BREAKER_CONSECUTIVE_FAILURES) {
      const reason: BreakerReason = unexpected ? 'chain_error' : 'consecutive_failures'
      const message = unexpected
        ? `Unexpected TRON network error (${send.code}). Automatic TRX payouts were paused.`
        : `${failureStreak} consecutive TRX payout failures. Automatic TRX payouts were paused.`
      await tripBreaker({ db, deps, actor, reason, message })
      result.breaker = { tripped: true, reason }
      deps.log('tron_auto_breaker_tripped', { reason, code: send.code })
      break
    }
  }

  let balanceAfter: bigint | null = null
  try {
    balanceAfter = await deps.getBalanceSun(network, wallet.address)
  } catch {
    balanceAfter = balanceSun
  }

  const note = stopped ?? (result.breaker?.tripped ? `breaker:${result.breaker.reason}` : null)
  return await finish({ note, balanceSun: balanceAfter })
}

/**
 * Picks up to `limit` requested items, oldest first, that pass the auto rules. Items that fail
 * a rule move to manual_review with the reason; items beyond the batch size stay requested for
 * the next run.
 */
async function stageEligibleItems(args: {
  db: Db
  deps: AutomationDeps
  settings: TronPayoutSettings
  network: TronNetwork
  limit: number
  rateFresh: boolean
}): Promise<{ eligible: Array<{ withdrawalId: string }>; heldForReview: number }> {
  const { db, deps, settings, network, limit, rateFresh } = args
  const nowMs = deps.now()
  const nowIso = new Date(nowMs).toISOString()

  const { data: itemRows, error: itemError } = await db
    .from('tron_payout_items')
    .select('*')
    .eq('status', 'awaiting_approval')
    .eq('network', network)
    .order('created_at', { ascending: true })
    .limit(Math.max(limit * 4, 50))
  if (itemError) {
    deps.log('tron_auto_read_failed', { code: 'requested_items' })
    return { eligible: [], heldForReview: 0 }
  }

  const items = ((itemRows ?? []) as unknown as ItemLite[])
    .slice()
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  if (items.length === 0) return { eligible: [], heldForReview: 0 }

  const { data: withdrawalRows, error: withdrawalError } = await db
    .from('withdrawals')
    .select('id,user_id,method,amount_naira,status,created_at')
    .in('id', items.map((item) => item.withdrawal_id))
  if (withdrawalError) {
    deps.log('tron_auto_read_failed', { code: 'requested_withdrawals' })
    return { eligible: [], heldForReview: 0 }
  }
  const withdrawals = new Map<string, WithdrawalLite>()
  for (const row of (withdrawalRows ?? []) as unknown as WithdrawalLite[]) withdrawals.set(row.id, row)

  const { data: profileRows, error: profileError } = await db
    .from('profiles')
    .select('id,status,created_at')
    .in('id', [...new Set(items.map((item) => item.user_id))])
  if (profileError) {
    deps.log('tron_auto_read_failed', { code: 'requested_profiles' })
    return { eligible: [], heldForReview: 0 }
  }
  const profiles = new Map<string, ProfileLite>()
  for (const row of (profileRows ?? []) as unknown as ProfileLite[]) profiles.set(row.id, row)

  const { data: todayRows, error: todayError } = await db
    .from('withdrawals')
    .select('id,user_id,amount_naira,status')
    .eq('method', 'tron')
    .gte('created_at', lagosDayStartIso(new Date(nowMs)))
  if (todayError) {
    deps.log('tron_auto_read_failed', { code: 'today_totals' })
    return { eligible: [], heldForReview: 0 }
  }
  const today = (todayRows ?? []) as unknown as Array<{ id: string; user_id: string; amount_naira: number | string | null; status: string }>

  const eligible: Array<{ withdrawalId: string }> = []
  let heldForReview = 0

  for (const item of items) {
    if (eligible.length >= limit) break

    const withdrawal = withdrawals.get(item.withdrawal_id)
    if (!withdrawal || withdrawal.method !== 'tron') continue
    if (!['pending', 'on_hold', 'approved'].includes(withdrawal.status)) continue
    const amountNaira = toWholeBigInt(withdrawal.amount_naira)
    if (!amountNaira || amountNaira <= 0n) continue

    let userToday = 0n
    let globalToday = 0n
    for (const row of today) {
      if (row.status === 'rejected' || row.id === withdrawal.id) continue
      const value = toWholeBigInt(row.amount_naira) ?? 0n
      globalToday += value
      if (row.user_id === withdrawal.user_id) userToday += value
    }

    const profile = profiles.get(item.user_id)
    const verdict = evaluateAutoRules({
      amountNaira,
      reviewThresholdNgn: toWholeBigInt(settings.review_threshold_ngn),
      isNewAddress: Boolean(item.is_new_address),
      accountStatus: profile?.status ?? null,
      accountCreatedAt: profile?.created_at ?? null,
      nowMs,
      caps: {
        amountNaira,
        maxPerWithdrawalNgn: toWholeBigInt(settings.max_per_withdrawal_ngn),
        perUserDailyNgn: toWholeBigInt(settings.per_user_daily_ngn),
        globalDailyNgn: toWholeBigInt(settings.global_daily_ngn),
        userTodayNaira: userToday,
        globalTodayNaira: globalToday,
      },
      rateFresh,
    })

    if (!verdict.ok) {
      heldForReview += 1
      const { error: holdError } = await db
        .from('tron_payout_items')
        .update({ status: 'manual_review', review_reason: verdict.reviewReason, last_error: verdict.error, updated_at: nowIso })
        .eq('withdrawal_id', item.withdrawal_id)
        .eq('status', 'awaiting_approval')
      if (holdError) deps.log('tron_auto_hold_failed', { withdrawalId: item.withdrawal_id })
      continue
    }

    eligible.push({ withdrawalId: item.withdrawal_id })
  }

  return { eligible, heldForReview }
}

async function reconcileStaleSending(args: {
  db: Db
  deps: AutomationDeps
  network: TronNetwork
  limit: number
  actor: string
}): Promise<{ attempted: number; sent: number; processing: number; failed: number }> {
  const { db, deps, network, limit, actor } = args
  const counts = { attempted: 0, sent: 0, processing: 0, failed: 0 }
  const cutoff = new Date(deps.now() - STALE_SENDING_MS).toISOString()
  const { data, error } = await db
    .from('tron_payout_items')
    .select('withdrawal_id')
    .eq('status', 'sending')
    .eq('network', network)
    .lt('last_attempt_at', cutoff)
    .order('last_attempt_at', { ascending: true })
    .limit(limit)
  if (error) return counts
  for (const row of (data ?? []) as Array<{ withdrawal_id: string }>) {
    const result = await processTronPayoutItem({ db, deps, withdrawalId: row.withdrawal_id, actor, manual: false })
    counts.attempted += 1
    if (result.ok && result.status === 'sent') counts.sent += 1
    else if (result.ok) counts.processing += 1
    else counts.failed += 1
  }
  return counts
}

async function countRecentRequests(db: Db, nowMs: number): Promise<number> {
  const since = new Date(nowMs - REQUEST_SPIKE_WINDOW_MINUTES * 60_000).toISOString()
  const { data, error } = await db.from('withdrawals').select('id').eq('method', 'tron').gte('created_at', since)
  if (error || !data) return 0
  return data.length
}

async function loadConsecutiveFailures(db: Db): Promise<number> {
  const { data, error } = await db
    .from('tron_payout_batches')
    .select('sent,failed,started_at')
    .order('started_at', { ascending: false })
    .limit(25)
  if (error || !data) return 0
  const rows = (data as Array<{ sent?: unknown; failed?: unknown; started_at?: unknown }>)
    .slice()
    .sort((a, b) => Date.parse(String(b.started_at ?? '')) - Date.parse(String(a.started_at ?? '')))
  return consecutiveFailuresFromBatches(rows)
}

async function tripBreaker(input: { db: Db; deps: AutomationDeps; actor: string; reason: BreakerReason; message: string }) {
  const { db, deps, reason, message } = input
  const nowIso = new Date(deps.now()).toISOString()
  const { error } = await db
    .from('tron_payout_settings')
    .update({ paused: true, paused_reason: reason, paused_at: nowIso, paused_by: 'circuit_breaker', updated_at: nowIso })
    .eq('id', true)
  if (error) deps.log('tron_auto_breaker_save_failed', { reason })
  try {
    await deps.emailAdmin({
      subject: `TRX payouts paused: ${reason.replaceAll('_', ' ')}`,
      text: [
        'Automatic TRX payouts were paused by the circuit breaker.',
        '',
        `Reason: ${reason}`,
        message,
        '',
        'Resuming needs the admin password and a fresh authenticator code in TRX Payouts.',
      ].join('\n'),
    })
  } catch {
    deps.log('tron_auto_breaker_email_failed', { reason })
  }
}

async function acquireRunLock(db: Db, deps: AutomationDeps, runId: string): Promise<'acquired' | 'taken' | 'unavailable'> {
  const nowMs = deps.now()
  const nowIso = new Date(nowMs).toISOString()
  const staleIso = new Date(nowMs - LOCK_STALE_MS).toISOString()

  const free = await db
    .from('tron_payout_lock')
    .update({ locked_at: nowIso, locked_by: runId, updated_at: nowIso })
    .eq('id', true)
    .is('locked_at', null)
    .select('id')
    .maybeSingle()
  if (free.error) return 'unavailable'
  if (free.data) return 'acquired'

  const stale = await db
    .from('tron_payout_lock')
    .update({ locked_at: nowIso, locked_by: runId, updated_at: nowIso })
    .eq('id', true)
    .lt('locked_at', staleIso)
    .select('id')
    .maybeSingle()
  if (stale.error) return 'unavailable'
  return stale.data ? 'acquired' : 'taken'
}

async function releaseRunLock(db: Db, deps: AutomationDeps, runId: string) {
  const nowIso = new Date(deps.now()).toISOString()
  const { error } = await db
    .from('tron_payout_lock')
    .update({ locked_at: null, locked_by: null, updated_at: nowIso })
    .eq('id', true)
    .eq('locked_by', runId)
  if (error) deps.log('tron_auto_lock_release_failed', { code: 'lock_release_failed' })
}
