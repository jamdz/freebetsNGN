import 'server-only'
import { MAX_PAYOUT_SUN } from '@/lib/tron/amount'
import { tronRpcUrl, type TronNetwork } from './config'

export type TronAccount = { address?: string; balance?: number; account_type?: number; [key: string]: unknown }
export type TronUnsignedTransaction = { txID: string; raw_data: Record<string, unknown>; raw_data_hex: string; visible?: boolean }
export type TronSignedTransaction = TronUnsignedTransaction & { signature: string[] }
export type TronTransactionInfo = { id?: string; fee?: number; blockNumber?: number; receipt?: { result?: string }; [key: string]: unknown }

async function postJson<T>(network: TronNetwork, path: string, body: unknown, timeoutMs = 10_000): Promise<T> {
  const response = await fetch(`${tronRpcUrl(network)}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`TRON node request failed (${response.status})`)
  return await response.json() as T
}

/** TRON nodes return error messages hex-encoded; keep a short printable form for logs and admin UI. */
export function decodeTronMessage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  let text = value
  if (/^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0) {
    try {
      const decoded = Buffer.from(value, 'hex').toString('utf8')
      if (decoded && /^[\x20-\x7E]+$/.test(decoded)) text = decoded
    } catch {
      // fall through with the original text
    }
  }
  return text.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 240) || undefined
}

export async function getTronAccount(network: TronNetwork, address: string): Promise<TronAccount> {
  return await postJson<TronAccount>(network, '/wallet/getaccount', { address, visible: true })
}

export async function getTronBalanceSun(network: TronNetwork, address: string): Promise<bigint> {
  const account = await getTronAccount(network, address)
  const balance = account?.balance
  return typeof balance === 'number' && Number.isSafeInteger(balance) && balance > 0 ? BigInt(balance) : 0n
}

/** wallet/getcontract returns a contract object for smart-contract addresses and {} for regular accounts. */
export async function isTronContractAddress(network: TronNetwork, address: string): Promise<boolean> {
  const result = await postJson<Record<string, unknown>>(network, '/wallet/getcontract', { value: address, visible: true })
  return Boolean(result && typeof result === 'object' && Object.keys(result).length > 0)
}

export async function createTrxTransferTransaction(network: TronNetwork, ownerAddress: string, toAddress: string, amountSun: bigint): Promise<TronUnsignedTransaction> {
  if (amountSun <= 0n || amountSun > MAX_PAYOUT_SUN) throw new Error('Invalid TRX amount')
  const result = await postJson<Partial<TronUnsignedTransaction> & { Error?: string }>(network, '/wallet/createtransaction', {
    owner_address: ownerAddress,
    to_address: toAddress,
    amount: Number(amountSun),
    visible: true,
  })
  if (result?.Error) throw new Error(`TRON node rejected the transaction: ${result.Error}`)
  if (!result?.txID || !result.raw_data_hex || !result.raw_data) throw new Error('TRON node returned an incomplete transaction')
  return result as TronUnsignedTransaction
}

export async function broadcastTronTransaction(network: TronNetwork, signedTx: TronSignedTransaction): Promise<{ ok: boolean; duplicate: boolean; code?: string; message?: string; txid?: string }> {
  const result = await postJson<{ result?: boolean; code?: string; message?: string; txid?: string }>(network, '/wallet/broadcasttransaction', signedTx)
  return {
    ok: result?.result === true,
    duplicate: result?.code === 'DUP_TRANSACTION_ERROR',
    code: result?.code,
    message: decodeTronMessage(result?.message),
    txid: result?.txid,
  }
}

export async function getTronTransactionInfo(network: TronNetwork, txid: string): Promise<TronTransactionInfo | null> {
  const result = await postJson<TronTransactionInfo>(network, '/wallet/gettransactioninfobyid', { value: txid })
  return result && typeof result === 'object' && Object.keys(result).length > 0 ? result : null
}
