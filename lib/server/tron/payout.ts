import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { queueNotification } from '@/lib/notifications'
import { sendEmail } from '@/lib/providers/email'
import { canUseTronNetwork, getTronNetwork } from './config'
import { broadcastTronTransaction, createTrxTransferTransaction, getTronTransactionInfo } from './rpc'
import { getBalanceSun } from './client'
import { estimateTrxTransferCost } from './fees'
import { getPublicWallet, signTronTransactionWithWallet } from './wallet'
import { loadTronSettings } from './settings'
import { refreshTronRate, resolveTronRate } from './rate'
import {
  processTronBatch as runTronBatch,
  processTronPayoutItem,
  quoteEstimate,
  quoteRateFields,
  type PayoutEngineDeps,
  type TronBatchResult,
  type TronSendResult,
} from './payout-engine'
import {
  runTronAutomaticBatch as runAutomationBatch,
  type AutomationDeps,
  type AutomationRunResult,
} from './automation'

type Db = ReturnType<typeof createAdminClient>

export { quoteEstimate, quoteRateFields }
export type { TronBatchResult, TronSendResult }

/**
 * Real network/vault wiring for the payout engine. Logs contain only item ids, txids and
 * error codes — never wallet addresses, keys or signatures.
 */
function createDeps(db: Db): PayoutEngineDeps {
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (event, info) => console.error(`[tron-payout] ${event}`, JSON.stringify(info)),
    getNetwork: getTronNetwork,
    canUseNetwork: canUseTronNetwork,
    loadSettings: () => loadTronSettings(db),
    resolveRate: (settings, allowFetch) => resolveTronRate(db, settings, { allowFetch }),
    getWallet: () => getPublicWallet(db),
    sign: ({ network, unsigned }) => signTronTransactionWithWallet(db, { network, unsigned }),
    getBalanceSun: (network, address) => getBalanceSun(network, address),
    createTransfer: ({ network, owner, to, amountSun }) => createTrxTransferTransaction(network, owner, to, amountSun),
    estimateChainFeeSun: async ({ network, to, serializedTxHex }) =>
      (await estimateTrxTransferCost({ network, toAddress: to, serializedTxHex })).totalFeeSun,
    broadcast: (network, signed) => broadcastTronTransaction(network, signed),
    getTxInfo: (network, txid) => getTronTransactionInfo(network, txid),
    notify: (event, userId, payload) => queueNotification(event as Parameters<typeof queueNotification>[0], userId, payload),
  }
}

function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))
}

/** Emails ADMIN_EMAIL. A missing address or SMTP failure is logged and never stops the run. */
async function emailAdmin(input: { subject: string; text: string }) {
  const to = process.env.ADMIN_EMAIL?.trim()
  if (!to) {
    console.error('[tron-payout] ADMIN_EMAIL is not set; breaker email skipped')
    return
  }
  const html = `<pre style="white-space:pre-wrap;font-family:inherit">${escapeEmailHtml(input.text)}</pre>`
  await sendEmail({ to, subject: input.subject, html, text: input.text })
}

/**
 * Real network/vault wiring plus the automatic-lane extras: the rate refresh at the start of
 * a run and the admin email the circuit breaker sends when it pauses payouts.
 */
function createAutomationDeps(db: Db): AutomationDeps {
  return {
    ...createDeps(db),
    refreshRate: async (settings) => {
      if (settings.rate_mode !== 'api') return resolveTronRate(db, settings, { allowFetch: false })
      const refreshed = await refreshTronRate(db, settings)
      if ('rate' in refreshed) return refreshed
      // A failed refresh may only fall back to the stored rate while it is still fresh.
      return resolveTronRate(db, settings, { allowFetch: false })
    },
    emailAdmin,
  }
}

/** Automatic batch run used by the cron job: rate refresh, auto-rules, breaker and batch log. */
export async function runTronAutomaticBatch(options: { actor: string; trigger?: 'cron' | 'admin'; db?: Db }): Promise<AutomationRunResult> {
  const db = options.db ?? createAdminClient()
  return await runAutomationBatch({
    db,
    deps: createAutomationDeps(db),
    actor: options.actor,
    trigger: options.trigger ?? 'cron',
  })
}

/** Body of the cron run: automatic batch plus the notification outbox drain. */
export async function runTronPayoutCron(): Promise<Record<string, unknown>> {
  const db = createAdminClient()
  const settings = await loadTronSettings(db)
  if (!settings) return { message: 'TRX payouts are not configured', batch: null }
  const batch = await runTronAutomaticBatch({ actor: 'cron', trigger: 'cron', db })
  return { batch }
}

/**
 * Sends one TRX payout (or reconciles one that already has a transaction). Safe to call
 * repeatedly and concurrently — see processTronPayoutItem.
 */
export async function sendTronPayout(withdrawalId: string, options: { actor: string; db?: Db; manual?: boolean }): Promise<TronSendResult> {
  const db = options.db ?? createAdminClient()
  return await processTronPayoutItem({
    db,
    withdrawalId,
    actor: options.actor,
    deps: createDeps(db),
    manual: options.manual !== false,
  })
}

/** processItem: same as sendTronPayout with the manual (admin-confirmed) retry policy. */
export async function processTronItem(withdrawalId: string, options: { actor: string; db?: Db }): Promise<TronSendResult> {
  return await sendTronPayout(withdrawalId, { ...options, manual: true })
}

/** Batch used by the cron job and the admin batch endpoint. Re-reads the kill switch per item. */
export async function processTronBatch(options: { actor: string; limit?: number; db?: Db; includeApproved?: boolean }): Promise<TronBatchResult> {
  const db = options.db ?? createAdminClient()
  return await runTronBatch({
    db,
    deps: createDeps(db),
    actor: options.actor,
    limit: options.limit,
    includeApproved: options.includeApproved,
  })
}
