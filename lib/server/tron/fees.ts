import 'server-only'
import type { TronNetwork } from './config'
import { accountExists, getTronClient } from './client'

export type TronChainFees = {
  /** Bandwidth price in sun per serialized byte (chain parameter getTransactionFee). */
  bandwidthFeePerByteSun: bigint
  /** Cost in sun to activate a brand-new recipient account. */
  newAccountFeeSun: bigint
}

export type TrxTransferCost = {
  bandwidthBytes: number
  bandwidthFeeSun: bigint
  newAccountFeeSun: bigint
  totalFeeSun: bigint
  recipientExists: boolean
}

function readChainParam(params: Array<{ key: string; value: number }>, keys: string[]): bigint | null {
  for (const key of keys) {
    const entry = params.find((item) => item.key === key)
    const value = Number(entry?.value)
    if (entry && Number.isFinite(value) && value >= 0) return BigInt(Math.trunc(value))
  }
  return null
}

/** Reads bandwidth price and new-account fee from the chain parameters. Throws if the node omits them. */
export async function getChainFees(network: TronNetwork): Promise<TronChainFees> {
  const params = await getTronClient(network).trx.getChainParameters()
  const bandwidthFeePerByteSun = readChainParam(params ?? [], ['getTransactionFee'])
  const newAccountFeeSun = readChainParam(params ?? [], ['getCreateNewAccountFeeInSystemContract', 'getCreateAccountFee'])
  if (bandwidthFeePerByteSun === null || newAccountFeeSun === null) {
    throw new Error('TRON chain parameters did not report bandwidth and new-account fees')
  }
  return { bandwidthFeePerByteSun, newAccountFeeSun }
}

export async function recipientAccountExists(network: TronNetwork, address: string): Promise<boolean> {
  return await accountExists(network, address)
}

/**
 * Cost of a native TRX transfer: serialized bandwidth bytes × chain bandwidth price, plus the
 * chain's new-account fee when the recipient is not activated yet. No fee value is hardcoded.
 */
export async function estimateTrxTransferCost(input: {
  network: TronNetwork
  toAddress: string
  serializedTxHex: string
}): Promise<TrxTransferCost> {
  const bandwidthBytes = Math.ceil(input.serializedTxHex.length / 2)
  if (!Number.isFinite(bandwidthBytes) || bandwidthBytes <= 0) throw new Error('TRON transaction payload is empty')
  const [fees, exists] = await Promise.all([
    getChainFees(input.network),
    recipientAccountExists(input.network, input.toAddress),
  ])
  const bandwidthFeeSun = BigInt(bandwidthBytes) * fees.bandwidthFeePerByteSun
  const newAccountFeeSun = exists ? 0n : fees.newAccountFeeSun
  return {
    bandwidthBytes,
    bandwidthFeeSun,
    newAccountFeeSun,
    totalFeeSun: bandwidthFeeSun + newAccountFeeSun,
    recipientExists: exists,
  }
}
