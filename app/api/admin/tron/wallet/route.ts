import { z } from 'zod'
import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminRead, requireTronAdminWrite, resolveAdminTronNetwork } from '@/lib/admin-tron'
import { canUseTronNetwork, getTronNetwork, isTronProduction } from '@/lib/server/tron/config'
import { isWalletEncryptionConfigured } from '@/lib/server/wallet-crypto'
import { normalizePrivateKey, tronAddressFromPrivateKey } from '@/lib/server/tron/keys'
import { getPublicWallet, setWalletKey } from '@/lib/server/tron/wallet'

export const runtime = 'nodejs'

const putSchema = z.object({
  private_key: z.string().min(1).max(200),
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
  confirm_replace: z.string().max(40).optional(),
}).strict()

export async function GET() {
  const auth = await requireTronAdminRead()
  if ('response' in auth) return auth.response

  let network: 'nile' | 'mainnet' | null = null
  let networkConfigError = false
  try { network = getTronNetwork() } catch { networkConfigError = true }

  try {
    const wallet = await getPublicWallet(auth.db)
    return Response.json({
      wallet,
      network,
      network_config_error: networkConfigError,
      testnet: network === 'nile',
      mainnet_allowed: network ? canUseTronNetwork(network) : false,
      production: isTronProduction(),
      encryption_configured: isWalletEncryptionConfigured(),
      network_mismatch: Boolean(wallet.network && network && wallet.network !== network),
    })
  } catch {
    return Response.json({ error: 'Unable to load the payout wallet. Is the wallet vault migration applied?' }, { status: 500 })
  }
}

export async function PUT(request: Request) {
  const parsed = putSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'A private key, admin password and authenticator code are required.' }, { status: 400 })

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response

  const net = resolveAdminTronNetwork()
  if (!net.ok) return net.response

  if (!isWalletEncryptionConfigured()) {
    return Response.json({ error: 'Wallet encryption is not configured. Set WALLET_ENCRYPTION_KEY (base64, 32 bytes) before storing a key.', code: 'encryption_not_configured' }, { status: 503 })
  }

  const normalized = normalizePrivateKey(parsed.data.private_key)
  if (!normalized) return Response.json({ error: 'Enter a valid TRON private key (64 hex characters).' }, { status: 400 })
  let derivedAddress: string
  try { derivedAddress = tronAddressFromPrivateKey(normalized) } catch { return Response.json({ error: 'Enter a valid TRON private key (64 hex characters).' }, { status: 400 }) }

  let existing
  try { existing = await getPublicWallet(auth.db) } catch { return Response.json({ error: 'Unable to read the payout wallet. Is the wallet vault migration applied?' }, { status: 500 }) }
  if (existing.configured && parsed.data.confirm_replace !== 'REPLACE KEY') {
    return Response.json({
      error: 'Type REPLACE KEY to confirm replacing the current payout wallet.',
      code: 'replace_confirmation_required',
      wallet: existing,
      new_address: derivedAddress,
    }, { status: 409 })
  }

  const result = await setWalletKey({ db: auth.db, privateKey: normalized, network: net.network, actor: auth.email })
  if (!result.ok) return Response.json({ error: result.error, code: result.code }, { status: result.code === 'invalid_key' ? 400 : 500 })

  await writeAudit(auth.db, result.replaced ? 'replace_tron_wallet_key' : 'set_tron_wallet_key', 'tron_payout_wallet', null, { fingerprint: result.wallet.fingerprint })
  return Response.json({ wallet: result.wallet, replaced: result.replaced })
}
