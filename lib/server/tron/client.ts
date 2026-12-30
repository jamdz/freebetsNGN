import 'server-only'
import { TronWeb } from 'tronweb'
import { tronRpcUrl, type TronNetwork } from './config'

const clients = new Map<TronNetwork, TronWeb>()

/** TronWeb bound to TRON_NETWORK; TRONGRID_API_KEY is sent as TRON-PRO-API-KEY when configured. */
export function getTronClient(network: TronNetwork): TronWeb {
  const existing = clients.get(network)
  if (existing) return existing
  const apiKey = process.env.TRONGRID_API_KEY?.trim()
  const client = new TronWeb({
    fullHost: tronRpcUrl(network),
    headers: apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {},
  })
  clients.set(network, client)
  return client
}

const BALANCE_TTL_MS = 30_000
const balanceCache = new Map<string, { sun: bigint; at: number }>()

/** Wallet TRX balance in sun, memoised for 30 seconds per network + address. */
export async function getBalanceSun(network: TronNetwork, address: string): Promise<bigint> {
  const key = `${network}:${address}`
  const cached = balanceCache.get(key)
  if (cached && Date.now() - cached.at < BALANCE_TTL_MS) return cached.sun
  const raw = await getTronClient(network).trx.getBalance(address)
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.trunc(value))) {
    throw new Error('TRON node returned an invalid balance')
  }
  const sun = BigInt(Math.trunc(value))
  balanceCache.set(key, { sun, at: Date.now() })
  return sun
}

export function invalidateBalanceCache(): void {
  balanceCache.clear()
}

/** True when the chain already has an activated account for the address. */
export async function accountExists(network: TronNetwork, address: string): Promise<boolean> {
  const account = await getTronClient(network).trx.getAccount(address)
  return Boolean(account && typeof account === 'object' && account.address)
}
