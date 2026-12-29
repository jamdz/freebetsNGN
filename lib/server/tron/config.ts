import 'server-only'

export type TronNetwork = 'nile' | 'mainnet'

/** TRON_NETWORK defaults to nile. An unknown value is treated as a misconfiguration, never as mainnet. */
export function getTronNetwork(): TronNetwork {
  const value = (process.env.TRON_NETWORK ?? '').trim().toLowerCase()
  if (!value || value === 'nile') return 'nile'
  if (value === 'mainnet') return 'mainnet'
  throw new Error('TRON_NETWORK must be "nile" or "mainnet"')
}

export function tronRpcUrl(network: TronNetwork): string {
  return network === 'mainnet' ? 'https://api.trongrid.io' : 'https://nile.trongrid.io'
}

export function isTronProduction(): boolean {
  return process.env.VERCEL_ENV === 'production'
}

/** Mainnet payouts are blocked everywhere except Vercel Production. Nile is allowed anywhere. */
export function canUseTronNetwork(network: TronNetwork): boolean {
  if (network === 'nile') return true
  return network === 'mainnet' && getTronNetwork() === 'mainnet' && isTronProduction()
}

export function isTronTestnet(): boolean {
  return getTronNetwork() === 'nile'
}

/** A withdrawal item is only payable on the node the current deployment is configured for. */
export function isItemPayableHere(itemNetwork: string): boolean {
  try {
    return itemNetwork === getTronNetwork() && canUseTronNetwork(itemNetwork as TronNetwork)
  } catch {
    return false
  }
}
