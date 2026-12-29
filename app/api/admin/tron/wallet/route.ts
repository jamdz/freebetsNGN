import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { canUseTronNetwork, getTronNetwork } from '@/lib/server/tron/config'
import { encryptWalletKey, normalizePrivateKey, tronAddressFromPrivateKey } from '@/lib/server/tron/keys'

const saveSchema = z.object({ admin_password: z.string().min(1), private_key: z.string().min(1).max(200) }).strict()
const deleteSchema = z.object({ admin_password: z.string().min(1) }).strict()

export async function PUT(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = saveSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'A private key and admin password are required.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  let network: 'nile' | 'mainnet'
  try {
    network = getTronNetwork()
  } catch {
    return NextResponse.json({ error: 'TRON network is not configured correctly.' }, { status: 500 })
  }
  if (!canUseTronNetwork(network)) {
    return NextResponse.json({ error: 'Mainnet wallet keys can only be saved in Vercel Production.' }, { status: 403 })
  }

  const privateKey = normalizePrivateKey(parsed.data.private_key)
  if (!privateKey) return NextResponse.json({ error: 'Enter a valid TRON private key (64 hex characters).' }, { status: 400 })

  let address: string
  let encrypted: string
  try {
    address = tronAddressFromPrivateKey(privateKey)
    encrypted = encryptWalletKey(privateKey)
  } catch {
    return NextResponse.json({ error: 'The wallet key could not be encrypted. Check WALLET_ENCRYPTION_KEY.' }, { status: 500 })
  }

  const now = new Date().toISOString()
  const admin = process.env.ADMIN_EMAIL ?? 'admin'
  const { error } = await auth.supabase.from('tron_payout_wallet').upsert(
    { id: true, network, address, encrypted_private_key: encrypted, updated_at: now, updated_by: admin },
    { onConflict: 'id' },
  )
  if (error) return NextResponse.json({ error: 'Unable to save the payout wallet. Is the TRON migration applied?' }, { status: 500 })

  await writeAudit(auth.supabase, 'update_tron_wallet', 'tron_payout_wallet', null, { address, network })
  return NextResponse.json({ wallet: { configured: true, address, network, updated_at: now } })
}

export async function DELETE(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = deleteSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Admin password required.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  const { error } = await auth.supabase.from('tron_payout_wallet').delete().eq('id', true)
  if (error) return NextResponse.json({ error: 'Unable to remove the payout wallet.' }, { status: 500 })
  await writeAudit(auth.supabase, 'delete_tron_wallet', 'tron_payout_wallet', null)
  return NextResponse.json({ wallet: { configured: false, address: null, network: null, updated_at: null } })
}
