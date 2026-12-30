import { requireTronAdminRead } from '@/lib/admin-tron'
import { canUseTronNetwork, getTronNetwork } from '@/lib/server/tron/config'
import { getBalanceSun } from '@/lib/server/tron/client'
import { getPublicWallet } from '@/lib/server/tron/wallet'
import { loadTronSettings } from '@/lib/server/tron/settings'
import { resolveTronRate } from '@/lib/server/tron/rate'
import { serializeRate } from '@/lib/server/tron/serialize'
import { formatTrx, SUN_PER_TRX } from '@/lib/tron/amount'

export const runtime = 'nodejs'

export async function GET() {
  const auth = await requireTronAdminRead()
  if ('response' in auth) return auth.response

  let network: 'nile' | 'mainnet'
  try {
    network = getTronNetwork()
  } catch {
    return Response.json({ error: 'TRON_NETWORK must be "nile" or "mainnet".' }, { status: 500 })
  }
  if (!canUseTronNetwork(network)) {
    return Response.json({ error: 'Mainnet balance checks are only allowed on Production.', code: 'mainnet_production_only' }, { status: 403 })
  }

  let wallet
  try {
    wallet = await getPublicWallet(auth.db)
  } catch {
    return Response.json({ error: 'Unable to load the payout wallet. Is the wallet vault migration applied?' }, { status: 500 })
  }

  const refreshedAt = new Date().toISOString()
  if (!wallet.configured || !wallet.address) {
    return Response.json({ wallet, network, testnet: network === 'nile', wallet_configured: false, balance_trx_sun: null, balance_trx: null, value_usd_micro: null, value_ngn_micro: null, rate: null, rate_error: null, low_balance: false, low_trx_alert_sun: null, refreshed_at: refreshedAt })
  }
  if (wallet.network !== network) {
    return Response.json({
      wallet, network, testnet: network === 'nile', wallet_configured: true,
      balance_trx_sun: null, balance_trx: null, value_usd_micro: null, value_ngn_micro: null, rate: null,
      rate_error: `The saved wallet is for ${wallet.network}, but this deployment pays on ${network}.`,
      low_balance: false, low_trx_alert_sun: null, refreshed_at: refreshedAt,
    })
  }

  let balanceSun: bigint
  try {
    balanceSun = await getBalanceSun(network, wallet.address)
  } catch {
    return Response.json({ error: 'The TRON node is unavailable right now. Try again shortly.' }, { status: 502 })
  }

  const settings = await loadTronSettings(auth.db)
  const resolved = settings ? await resolveTronRate(auth.db, settings, { allowFetch: false }) : { error: 'TRX payout settings are not available.' }
  const rate = 'rate' in resolved ? resolved.rate : null
  const rateError = 'error' in resolved ? resolved.error : null

  const valueUsdMicro = rate ? (balanceSun * rate.usdPerTrxMicro) / SUN_PER_TRX : null
  const valueNgnMicro = rate ? (balanceSun * rate.ngnPerTrxMicro) / SUN_PER_TRX : null
  const lowAlertSun = settings ? BigInt(settings.low_trx_alert_sun ?? 0) : null

  return Response.json({
    wallet,
    network,
    testnet: network === 'nile',
    wallet_configured: true,
    balance_trx_sun: balanceSun.toString(),
    balance_trx: formatTrx(balanceSun),
    value_usd_micro: valueUsdMicro === null ? null : valueUsdMicro.toString(),
    value_ngn_micro: valueNgnMicro === null ? null : valueNgnMicro.toString(),
    rate: rate ? serializeRate(rate) : null,
    rate_error: rateError,
    low_balance: lowAlertSun !== null ? balanceSun < lowAlertSun : false,
    low_trx_alert_sun: lowAlertSun === null ? null : lowAlertSun.toString(),
    refreshed_at: refreshedAt,
  })
}
