'use client'

import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Button } from '@/components/ui/button'
import { formatMicro, formatTrx } from '@/lib/tron/amount'
import { formatDate, sendAdminJson } from './api'
import { TronAlert, TronCard, TronPill, inputClass } from './card'
import type { SensitiveAction } from './sensitive-action-dialog'
import type { BalanceResponse, WalletResponse } from './types'

const PRIVATE_KEY_PATTERN = /^(0x)?[0-9a-fA-F]{64}$/

type Props = {
  data: WalletResponse
  balance: BalanceResponse | null
  ask: (action: SensitiveAction) => void
  onRefresh: () => Promise<void>
  notify: (message: string) => void
  audit: (action: string, target: string) => void
}

export function WalletCard({ data, balance, ask, onRefresh, notify, audit }: Props) {
  const [privateKey, setPrivateKey] = useState('')
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState(false)
  const address = data.wallet.address
  const configured = data.wallet.configured
  const locked = Boolean(data.network === 'mainnet' && !data.mainnet_allowed)

  // The QR encodes the public address only — never a key.
  useEffect(() => {
    let cancelled = false
    setQr('')
    if (!address) return
    QRCode.toDataURL(address, { errorCorrectionLevel: 'M', margin: 1, width: 132 })
      .then((url) => { if (!cancelled) setQr(url) })
      .catch(() => { if (!cancelled) setQr('') })
    return () => { cancelled = true }
  }, [address])

  const copyAddress = async () => {
    if (!address) return
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      notify('Copy failed — select the address and copy it manually.')
    }
  }

  const keyValid = PRIVATE_KEY_PATTERN.test(privateKey.trim())

  const submitKey = () => {
    const key = privateKey.trim()
    if (!PRIVATE_KEY_PATTERN.test(key)) return
    const oldBalance = balance?.balance_trx_sun
      ? `${formatTrx(balance.balance_trx_sun)} TRX${balance.value_ngn_micro ? ` (\u20a6${formatMicro(balance.value_ngn_micro)})` : ''}`
      : null
    ask({
      title: configured ? 'Replace the payout wallet key' : 'Store the payout wallet key',
      description: configured
        ? `The current wallet ${address}${oldBalance ? ` holds ${oldBalance}` : ''}. The new key is validated, its address derived, then encrypted with AES-256-GCM under WALLET_ENCRYPTION_KEY. It is never shown again.`
        : `The key is validated, its address derived, then encrypted with AES-256-GCM under WALLET_ENCRYPTION_KEY and bound to its row. It is never returned by any endpoint.`,
      confirmLabel: configured ? 'Replace key' : 'Store key',
      danger: configured,
      phrase: configured ? { expected: 'REPLACE KEY', label: 'Type REPLACE KEY to confirm replacing the wallet' } : undefined,
      run: async ({ password, totp }) => {
        try {
          const result = await sendAdminJson<{ wallet: { address: string } }>('/api/admin/tron/wallet', 'PUT', {
            private_key: key,
            admin_password: password,
            totp_code: totp,
            confirm_replace: configured ? 'REPLACE KEY' : undefined,
          })
          audit(configured ? 'replace_tron_wallet_key' : 'set_tron_wallet_key', result.wallet.address)
          notify(`${configured ? 'Payout wallet replaced' : 'Payout wallet stored'}: ${result.wallet.address}.`)
          await onRefresh()
        } finally {
          setPrivateKey('')
        }
      },
    })
  }

  return <TronCard
    title="Payout wallet"
    subtitle="The hot wallet that signs native TRX payouts. The key is write-only."
    action={<TronPill tone={data.wallet.key_set ? 'primary' : 'danger'}>{data.wallet.key_set ? 'Key stored' : 'No key'}</TronPill>}
  >
    {data.wallet.key_set && address && <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      <div className="flex size-[132px] shrink-0 items-center justify-center rounded-lg border border-border bg-background p-2">
        {qr ? <img src={qr} width={116} height={116} alt={`QR code for TRX payout wallet address ${address}`} className="size-[116px]" />
          : <span className="text-center text-[10px] leading-tight text-muted-foreground">QR unavailable</span>}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Address</p>
        <p className="mt-1 break-all font-mono text-sm font-semibold text-foreground">{address}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void copyAddress()}>{copied ? 'Copied' : 'Copy address'}</Button>
          <TronPill>{data.wallet.network ?? data.network ?? 'unknown'}</TronPill>
        </div>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Fingerprint</dt>
          <dd className="font-mono text-foreground">{data.wallet.fingerprint ?? '—'}</dd>
          <dt className="text-muted-foreground">Key version</dt>
          <dd className="font-mono text-foreground">v{data.wallet.key_version ?? 1}</dd>
          <dt className="text-muted-foreground">Updated</dt>
          <dd className="text-foreground">{formatDate(data.wallet.updated_at)}{data.wallet.updated_by ? ` · ${data.wallet.updated_by}` : ''}</dd>
        </dl>
      </div>
    </div>}

    {!configured && <TronAlert tone="warning">No payout wallet key is stored. TRX payouts stay blocked until a key is added and the kill switch is turned off.</TronAlert>}

    {!data.encryption_configured && <div className="mt-3"><TronAlert>WALLET_ENCRYPTION_KEY is not configured on this deployment. Storing a key is blocked until it is set (base64, 32 bytes).</TronAlert></div>}
    {data.network_config_error && <div className="mt-3"><TronAlert>TRON_NETWORK is set to an unknown value. It must be &quot;nile&quot; or &quot;mainnet&quot;.</TronAlert></div>}
    {data.network_mismatch && <div className="mt-3"><TronAlert tone="warning">The stored wallet is for {data.wallet.network}, but this deployment pays on {data.network}. Payouts are blocked until they match.</TronAlert></div>}
    {locked && <div className="mt-3"><TronAlert>Mainnet keys can only be stored in Vercel Production.</TronAlert></div>}

    <div className="mt-4 border-t border-border pt-4">
      <label className="flex flex-col text-sm font-medium text-foreground" htmlFor="tron-wallet-private-key">
        <span>{configured ? 'Replace private key' : 'Add private key'}</span>
        <input
          id="tron-wallet-private-key"
          className={`${inputClass} font-mono`}
          type="password"
          name="tron-wallet-key"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="64 hex characters (0x optional)"
          value={privateKey}
          onChange={(event) => setPrivateKey(event.target.value)}
          disabled={locked || !data.encryption_configured}
        />
      </label>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">Write-only: the key is cleared after submit, encrypted before storage and never returned, logged or echoed back. Replacing an existing key asks you to type REPLACE KEY and shows the current address balance first.</p>
      <Button className="mt-3" disabled={locked || !data.encryption_configured || !keyValid} onClick={submitKey}>{configured ? 'Replace wallet key' : 'Store wallet key'}</Button>
    </div>
  </TronCard>
}
