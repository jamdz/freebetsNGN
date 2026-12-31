import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { queueNotification } from '@/lib/notifications'
import { canUseTronNetwork, getTronNetwork } from './config'
import { broadcastTronTransaction, createTrxTransferTransaction, getTronTransactionInfo } from './rpc'
import { getBalanceSun } from './client'
import { estimateTrxTransferCost } from './fees'
import { getPublicWallet, signTronTransactionWithWallet } from './wallet'
import { loadTronSettings } from './settings'
import { resolveTronRate } from './rate'
import {
  processTronBatch as runTronBatch,
  processTronPayoutItem,
  quoteEstimate,
  quoteRateFields,
  type PayoutEngineDeps,
  type TronBatchResult,
  type TronSendResult,
} from './payout-engine'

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
