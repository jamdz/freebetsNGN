'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AdminPasswordDialog } from '@/components/admin/admin-password-dialog'
import { formatNaira } from '@/lib/format'
import { formatMicro, formatTrx, parseDecimalToMicro, shortenTronAddress } from '@/lib/tron/amount'

const fetcher = async (url: string) => {
  const response = await fetch(url, { cache: 'no-store' })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? 'Request failed')
  return body
}

async function sendJson(url: string, method: string, body: unknown) {
  const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error ?? 'Request failed')
  return payload
}

type ConfirmRequest = { title: string; description: string; confirmLabel: string; run: (password: string) => Promise<void> }

type TronSettings = {
  rate_source: 'manual' | 'coingecko'
  manual_ngn_per_trx_micro: number | null
  manual_usd_per_trx_micro: number | null
  manual_rates_updated_at: string | null
  markup_bps: number
  max_rate_age_minutes: number
  compute_rate_at: 'request' | 'send'
  deviation_threshold_bps: number
  auto_batch_enabled: boolean
  auto_batch_max_items: number
  cached_rate_at: string | null
  updated_at: string
  updated_by: string | null
}

type TronItem = {
  id: string
  withdrawal_id: string
  network: string
  address: string
  is_new_address: boolean
  status: string
  review_reason: string | null
  rate_override_approved: boolean
  estimate_trx_sun: string | null
  quote_ngn_per_trx_micro: number | null
  final_trx_sun: string | null
  final_ngn_per_trx_micro: number | null
  txid: string | null
  attempt_count: number
  last_error: string | null
  last_attempt_at: string | null
  sent_at: string | null
  created_at: string
  payable_here: boolean
  reference: string | null
  amount_naira: number | null
  fee_naira: number | null
  withdrawal_status: string | null
  reject_reason: string | null
  provider_reference: string | null
  user: { nickname?: string | null; email?: string | null } | null
}

type Overview = {
  migrationApplied: boolean
  networkConfigError: boolean
  network: 'nile' | 'mainnet'
  testnet: boolean
  mainnetAllowed: boolean
  tronEnabled: boolean
  rules: { paused: boolean; minCashNaira: number; cashFeeNaira: number }
  settings: TronSettings | null
  rate: { ngn_per_trx_micro: number; usd_per_trx_micro: number | null; base_ngn_per_trx_micro: number; source: string; at: string } | null
  rateError: string | null
  wallet: { configured: boolean; address: string | null; network: string | null; updated_at: string | null; updated_by?: string | null }
  blocked: Array<{ address: string; reason: string | null; created_at: string }>
  items: TronItem[]
  counts: Record<string, number>
}

const statusTone: Record<string, string> = {
  awaiting_approval: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30',
  manual_review: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  approved: 'bg-primary/10 text-primary border-primary/30',
  sending: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30',
  sent: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  failed: 'bg-destructive/10 text-destructive border-destructive/30',
  cancelled: 'bg-muted text-muted-foreground border-border',
}

const reviewLabels: Record<string, string> = {
  new_address: 'New wallet address for this user',
  rate_deviation: 'Rate moved beyond the allowed deviation',
  rate_unavailable: 'TRX rate was unavailable at send time',
  amount_out_of_range: 'TRX amount is outside the allowed range',
}

function formatDate(value: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })
}

function explorerUrl(network: string, txid: string) {
  return network === 'mainnet' ? `https://tronscan.org/#/transaction/${txid}` : `https://nile.tronscan.org/#/transaction/${txid}`
}

export function TronPayoutsPanel({ audit }: { audit: (action: string, target: string) => void }) {
  const swr = useSWR<Overview>('/api/admin/tron/overview', fetcher, { refreshInterval: 30_000 })
  const [pending, setPending] = useState<ConfirmRequest | null>(null)
  const [toast, setToast] = useState('')
  const data = swr.data

  const askConfirm = (request: ConfirmRequest) => setPending(request)
  const notify = (message: string) => setToast(message)

  if (swr.error && !data) return <div className="space-y-3"><p className="text-sm text-destructive">Unable to load TRX payouts: {swr.error.message}</p><Button variant="outline" onClick={() => void swr.mutate()}>Retry</Button></div>
  if (!data) return <div className="h-64 animate-pulse rounded-xl bg-muted" />

  return <section className="max-w-5xl space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-primary">Admin console</p>
        <h1 className="text-2xl font-bold">TRX payouts</h1>
        <p className="text-sm text-muted-foreground">Native TRX only — no tokens and no smart-contract calls.</p>
      </div>
      <div className="flex items-center gap-2">
        <Badge className={data.testnet ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'}>{data.testnet ? 'TESTNET · Nile' : 'MAINNET'}</Badge>
        <Button variant="outline" size="sm" onClick={() => void swr.mutate()}>Refresh</Button>
      </div>
    </div>

    {data.networkConfigError && <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">TRON_NETWORK is set to an unknown value. It must be &quot;nile&quot; or &quot;mainnet&quot;.</p>}
    {data.network === 'mainnet' && !data.mainnetAllowed && <p role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">Mainnet payouts and wallet keys are blocked here. They only work in Vercel Production.</p>}
    {toast && <p className="rounded-xl border border-primary/30 bg-primary/10 p-3 text-sm">{toast}</p>}

    {!data.migrationApplied ? <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
      <p className="font-semibold">The TRON database migration has not been applied yet.</p>
      <p className="mt-1 text-muted-foreground">Apply <code className="font-mono">supabase/migrations/20261229000000_tron_payouts.sql</code> in the Supabase SQL editor, then press Refresh. TRX withdrawals stay hidden from users until you also switch them on.</p>
    </div> : <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border p-4">
          <p className="text-xs text-muted-foreground">TRX withdrawals</p>
          <p className="mt-1 text-lg font-bold">{data.tronEnabled ? 'Enabled' : 'Disabled'}</p>
          <Button className="mt-3" size="sm" variant={data.tronEnabled ? 'outline' : 'default'} onClick={() => askConfirm({
            title: data.tronEnabled ? 'Switch off TRX withdrawals' : 'Switch on TRX withdrawals',
            description: data.tronEnabled ? 'Users will no longer be able to request TRX payouts.' : 'The user-facing Bank transfer option becomes TRX (TRON) once this is on.',
            confirmLabel: data.tronEnabled ? 'Disable TRX' : 'Enable TRX',
            run: async (password) => {
              await sendJson('/api/admin/tron/settings', 'PATCH', { admin_password: password, tron_enabled: !data.tronEnabled })
              audit('update_withdrawal_rules', 'tron_enabled')
              notify(data.tronEnabled ? 'TRX withdrawals are now disabled.' : 'TRX withdrawals are now enabled.')
              await swr.mutate()
            },
          })}>{data.tronEnabled ? 'Disable' : 'Enable'}</Button>
        </div>
        <div className="rounded-xl border p-4">
          <p className="text-xs text-muted-foreground">Current rate ({data.rate?.source === 'coingecko' ? 'CoinGecko' : 'Manual'})</p>
          {data.rate ? <>
            <p className="mt-1 text-lg font-bold">₦{formatMicro(data.rate.ngn_per_trx_micro)} / TRX</p>
            <p className="text-xs text-muted-foreground">{data.rate.usd_per_trx_micro ? `$${formatMicro(data.rate.usd_per_trx_micro)} · ` : ''}as of {formatDate(data.rate.at)}</p>
          </> : <p className="mt-1 text-sm text-destructive">{data.rateError ?? 'Rate unavailable'}</p>}
          {data.settings?.rate_source === 'coingecko' && <Button className="mt-3" size="sm" variant="outline" onClick={() => askConfirm({
            title: 'Refresh live TRX rate',
            description: 'Fetch the latest TRON price from CoinGecko and replace the cached rate.',
            confirmLabel: 'Refresh rate',
            run: async (password) => {
              const result = await sendJson('/api/admin/tron/rates', 'POST', { admin_password: password })
              audit('refresh_tron_rate', 'tron_rate')
              notify(`Live rate refreshed: ₦${formatMicro(result.rate.ngn_per_trx_micro)} per TRX.`)
              await swr.mutate()
            },
          })}>Refresh rate</Button>}
        </div>
        <div className="rounded-xl border p-4">
          <p className="text-xs text-muted-foreground">Payout wallet</p>
          <p className="mt-1 text-lg font-bold">{data.wallet.configured ? 'Configured' : 'Not configured'}</p>
          {data.wallet.configured && <p className="font-mono text-xs text-muted-foreground" title={data.wallet.address ?? undefined}>{shortenTronAddress(data.wallet.address ?? '')} · {data.wallet.network}</p>}
        </div>
        <div className="rounded-xl border p-4">
          <p className="text-xs text-muted-foreground">Wait-list</p>
          <p className="mt-1 text-lg font-bold">{data.counts.awaiting_approval + data.counts.manual_review + data.counts.approved + data.counts.sending} open</p>
          <p className="text-xs text-muted-foreground">{data.counts.manual_review} to review · {data.counts.sending} sending</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={() => askConfirm({
            title: 'Run TRX payout batch',
            description: 'Sends every approved TRX payout (and reconciles stale broadcasts) up to the batch size.',
            confirmLabel: 'Run batch',
            run: async (password) => {
              const result = await sendJson('/api/admin/tron/batch', 'POST', { admin_password: password })
              const s = result.summary
              audit('tron_payout_batch', 'tron_payouts')
              notify(`Batch finished: ${s.attempted} attempted · ${s.sent} sent · ${s.processing} pending confirmation · ${s.failed} need attention.`)
              await swr.mutate()
            },
          })}>Run batch now</Button>
        </div>
      </div>

      {data.settings && <TronSettingsForm key={`${data.settings.updated_at}-${data.settings.rate_source}`} settings={data.settings} askConfirm={askConfirm} onSaved={async (message) => { notify(message); await swr.mutate() }} />}

      <WalletCard data={data} askConfirm={askConfirm} onChanged={async (message) => { notify(message); await swr.mutate() }} />

      <BlocklistCard data={data} askConfirm={askConfirm} onChanged={async (message) => { notify(message); await swr.mutate() }} />

      <PayoutQueue data={data} askConfirm={askConfirm} onChanged={async (message) => { notify(message); await swr.mutate() }} />
    </>}

    <AdminPasswordDialog
      open={Boolean(pending)}
      onOpenChange={(open) => { if (!open) setPending(null) }}
      title={pending?.title ?? ''}
      description={pending?.description ?? ''}
      confirmLabel={pending?.confirmLabel ?? 'Confirm'}
      onConfirm={async (password) => { if (!pending) return; await pending.run(password) }} />
  </section>
}

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return <section className="rounded-xl border bg-card p-4">
    <h2 className="font-display text-lg font-bold">{title}</h2>
    {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
    <div className="mt-3">{children}</div>
  </section>
}

function TronSettingsForm({ settings, askConfirm, onSaved }: { settings: TronSettings; askConfirm: (request: ConfirmRequest) => void; onSaved: (message: string) => Promise<void> }) {
  const [source, setSource] = useState(settings.rate_source)
  const [manualNgn, setManualNgn] = useState(settings.manual_ngn_per_trx_micro ? formatMicro(settings.manual_ngn_per_trx_micro) : '')
  const [manualUsd, setManualUsd] = useState(settings.manual_usd_per_trx_micro ? formatMicro(settings.manual_usd_per_trx_micro) : '')
  const [markupPct, setMarkupPct] = useState(String(settings.markup_bps / 100))
  const [maxAge, setMaxAge] = useState(String(settings.max_rate_age_minutes))
  const [computeAt, setComputeAt] = useState(settings.compute_rate_at)
  const [deviationPct, setDeviationPct] = useState(String(settings.deviation_threshold_bps / 100))
  const [autoBatch, setAutoBatch] = useState(settings.auto_batch_enabled)
  const [batchSize, setBatchSize] = useState(String(settings.auto_batch_max_items))
  const [localError, setLocalError] = useState('')

  const save = () => {
    setLocalError('')
    const ngnMicro = manualNgn.trim() ? parseDecimalToMicro(manualNgn.trim()) : null
    const usdMicro = manualUsd.trim() ? parseDecimalToMicro(manualUsd.trim()) : null
    if (manualNgn.trim() && (!ngnMicro || ngnMicro <= 0n)) { setLocalError('Enter a valid NGN-per-TRX rate (up to 6 decimals).'); return }
    if (manualUsd.trim() && (!usdMicro || usdMicro <= 0n)) { setLocalError('Enter a valid USD-per-TRX rate (up to 6 decimals).'); return }
    if (source === 'manual' && !ngnMicro) { setLocalError('Manual rates need an NGN-per-TRX value.'); return }
    const markupBps = Math.round(Number(markupPct) * 100)
    const deviationBps = Math.round(Number(deviationPct) * 100)
    const maxAgeMinutes = Number(maxAge)
    const maxItems = Number(batchSize)
    if (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > 5000) { setLocalError('Markup must be between 0% and 50%.'); return }
    if (!Number.isInteger(deviationBps) || deviationBps < 0 || deviationBps > 5000) { setLocalError('Deviation threshold must be between 0% and 50%.'); return }
    if (!Number.isInteger(maxAgeMinutes) || maxAgeMinutes < 1 || maxAgeMinutes > 1440) { setLocalError('Max rate age must be between 1 and 1440 minutes.'); return }
    if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 25) { setLocalError('Batch size must be between 1 and 25.'); return }

    askConfirm({
      title: 'Save TRX payout settings',
      description: 'These settings control rates, automatic TRX amount calculation, and automatic batches.',
      confirmLabel: 'Save settings',
      run: async (password) => {
        await sendJson('/api/admin/tron/settings', 'PATCH', {
          admin_password: password,
          settings: {
            rate_source: source,
            manual_ngn_per_trx_micro: ngnMicro ? Number(ngnMicro) : null,
            manual_usd_per_trx_micro: usdMicro ? Number(usdMicro) : null,
            markup_bps: markupBps,
            max_rate_age_minutes: maxAgeMinutes,
            compute_rate_at: computeAt,
            deviation_threshold_bps: deviationBps,
            auto_batch_enabled: autoBatch,
            auto_batch_max_items: maxItems,
          },
        })
        await onSaved('TRX payout settings saved.')
      },
    })
  }

  const field = 'mt-1 h-9 w-full rounded-lg border bg-background px-3 text-sm'
  const label = 'flex flex-col text-sm'

  return <Card title="Rates and automation" subtitle={`Last saved ${formatDate(settings.updated_at)}${settings.updated_by ? ` by ${settings.updated_by}` : ''}`}>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={label}><span>Rate source</span>
        <select className={field} value={source} onChange={(event) => setSource(event.target.value as 'manual' | 'coingecko')}>
          <option value="manual">Manual rate</option>
          <option value="coingecko">CoinGecko (live)</option>
        </select>
      </label>
      <label className={label}><span>Markup %</span>
        <input className={field} type="number" min={0} max={50} step="0.01" value={markupPct} onChange={(event) => setMarkupPct(event.target.value)} />
      </label>
      <label className={label}><span>Manual NGN per TRX</span>
        <input className={field} inputMode="decimal" placeholder="e.g. 250.5" value={manualNgn} onChange={(event) => setManualNgn(event.target.value)} />
      </label>
      <label className={label}><span>Manual USD per TRX (optional)</span>
        <input className={field} inputMode="decimal" placeholder="e.g. 0.29" value={manualUsd} onChange={(event) => setManualUsd(event.target.value)} />
      </label>
      <label className={label}><span>Max rate age (minutes)</span>
        <input className={field} type="number" min={1} max={1440} value={maxAge} onChange={(event) => setMaxAge(event.target.value)} />
      </label>
      <label className={label}><span>Final TRX is computed</span>
        <select className={field} value={computeAt} onChange={(event) => setComputeAt(event.target.value as 'request' | 'send')}>
          <option value="send">At send time (default)</option>
          <option value="request">At request time (locked quote)</option>
        </select>
      </label>
      <label className={label}><span>Manual review when rate moves more than (%)</span>
        <input className={field} type="number" min={0} max={50} step="0.1" value={deviationPct} onChange={(event) => setDeviationPct(event.target.value)} />
      </label>
      <label className={label}><span>Batch size</span>
        <input className={field} type="number" min={1} max={25} value={batchSize} onChange={(event) => setBatchSize(event.target.value)} />
      </label>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" checked={autoBatch} onChange={(event) => setAutoBatch(event.target.checked)} />
        Automatic batches (cron sends every approved TRX payout, up to the batch size). Off by default.
      </label>
    </div>
    {localError && <p role="alert" className="mt-3 text-sm text-destructive">{localError}</p>}
    <Button className="mt-3" onClick={save}>Save TRX settings</Button>
  </Card>
}

function WalletCard({ data, askConfirm, onChanged }: { data: Overview; askConfirm: (request: ConfirmRequest) => void; onChanged: (message: string) => Promise<void> }) {
  const [privateKey, setPrivateKey] = useState('')
  const walletLocked = data.network === 'mainnet' && !data.mainnetAllowed

  const saveKey = () => {
    if (!/^(0x)?[0-9a-fA-F]{64}$/.test(privateKey.trim())) return
    askConfirm({
      title: data.wallet.configured ? 'Replace the TRX payout wallet key' : 'Save the TRX payout wallet key',
      description: `The key is encrypted at rest with WALLET_ENCRYPTION_KEY for the ${data.network} network and is never shown again.`,
      confirmLabel: 'Save wallet key',
      run: async (password) => {
        const result = await sendJson('/api/admin/tron/wallet', 'PUT', { admin_password: password, private_key: privateKey.trim() })
        setPrivateKey('')
        await onChanged(`Payout wallet saved: ${result.wallet.address} (${result.wallet.network}).`)
      },
    })
  }

  return <Card title="Payout wallet" subtitle="The hot wallet that signs and broadcasts native TRX payouts.">
    {data.wallet.configured ? <div className="mb-3 rounded-lg border bg-muted/40 p-3 text-sm">
      <p className="font-mono break-all">{data.wallet.address}</p>
      <p className="mt-1 text-xs text-muted-foreground">Network {data.wallet.network} · saved {formatDate(data.wallet.updated_at)}</p>
      <Button className="mt-3" size="sm" variant="outline" onClick={() => askConfirm({
        title: 'Remove the TRX payout wallet',
        description: 'TRX payouts cannot be sent until a wallet key is saved again.',
        confirmLabel: 'Remove wallet',
        run: async (password) => {
          await sendJson('/api/admin/tron/wallet', 'DELETE', { admin_password: password })
          await onChanged('Payout wallet removed.')
        },
      })}>Remove wallet</Button>
    </div> : <p className="mb-3 text-sm text-muted-foreground">No wallet saved yet.</p>}

    <label className="flex flex-col text-sm">
      <span>{data.wallet.configured ? 'Replace private key' : 'Private key'}</span>
      <input className="mt-1 h-9 w-full rounded-lg border bg-background px-3 font-mono text-sm" type="password" autoComplete="off" spellCheck={false} placeholder="64 hex characters (0x optional)" value={privateKey} onChange={(event) => setPrivateKey(event.target.value)} disabled={walletLocked} />
    </label>
    <p className="mt-1 text-xs text-muted-foreground">Enter a throwaway key for {data.network === 'mainnet' ? 'mainnet' : 'Nile testnet'}. The key is encrypted with AES-256-GCM before it is stored and is never returned by any endpoint.</p>
    {walletLocked && <p className="mt-2 text-sm text-destructive">Mainnet keys can only be saved in Vercel Production.</p>}
    <Button className="mt-3" disabled={walletLocked || !/^(0x)?[0-9a-fA-F]{64}$/.test(privateKey.trim())} onClick={saveKey}>Save wallet key</Button>
  </Card>
}

function BlocklistCard({ data, askConfirm, onChanged }: { data: Overview; askConfirm: (request: ConfirmRequest) => void; onChanged: (message: string) => Promise<void> }) {
  const [address, setAddress] = useState('')
  const [reason, setReason] = useState('')

  const mutateList = async (action: 'add' | 'remove', target: string, message: string) => {
    askConfirm({
      title: action === 'add' ? 'Block this TRON address' : 'Unblock this TRON address',
      description: action === 'add' ? 'Users will not be able to request TRX payouts to this address.' : 'Users will be able to use this address again.',
      confirmLabel: action === 'add' ? 'Block address' : 'Unblock',
      run: async (password) => {
        await sendJson('/api/admin/tron/blocklist', 'POST', { admin_password: password, action, address: target, reason: reason.trim() || undefined })
        if (action === 'add') { setAddress(''); setReason('') }
        await onChanged(message)
      },
    })
  }

  return <Card title="Blocked addresses" subtitle="Addresses that can never receive a TRX payout. The payout wallet and the zero address are always rejected too.">
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex min-w-64 flex-1 flex-col text-sm"><span>TRON address</span>
        <input className="mt-1 h-9 w-full rounded-lg border bg-background px-3 font-mono text-sm" placeholder="T…" spellCheck={false} value={address} onChange={(event) => setAddress(event.target.value)} />
      </label>
      <label className="flex min-w-40 flex-1 flex-col text-sm"><span>Reason (optional)</span>
        <input className="mt-1 h-9 w-full rounded-lg border bg-background px-3 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <Button disabled={address.trim().length < 34} onClick={() => void mutateList('add', address.trim(), 'Address blocked.')}>Block</Button>
    </div>
    {data.blocked.length > 0 && <ul className="mt-3 divide-y rounded-lg border text-sm">
      {data.blocked.map((row) => <li key={row.address} className="flex flex-wrap items-center justify-between gap-2 p-2">
        <span className="font-mono text-xs break-all">{row.address}{row.reason ? <span className="ml-2 font-sans text-muted-foreground">· {row.reason}</span> : null}</span>
        <Button size="sm" variant="ghost" onClick={() => void mutateList('remove', row.address, 'Address unblocked.')}>Unblock</Button>
      </li>)}
    </ul>}
  </Card>
}

function PayoutQueue({ data, askConfirm, onChanged }: { data: Overview; askConfirm: (request: ConfirmRequest) => void; onChanged: (message: string) => Promise<void> }) {
  const act = (request: Omit<ConfirmRequest, 'run'> & { execute: (password: string) => Promise<void> }) => {
    askConfirm({
      title: request.title,
      description: request.description,
      confirmLabel: request.confirmLabel,
      run: async (password) => {
        await request.execute(password)
      },
    })
  }

  const approve = (item: TronItem) => act({
    title: 'Approve TRX payout',
    description: `Approve ${formatNaira(item.amount_naira ?? 0)} for TRX payout to ${shortenTronAddress(item.address)}. You still send it as a separate step.`,
    confirmLabel: 'Approve',
    execute: async (password) => {
      await sendJson(`/api/admin/withdrawals/${item.withdrawal_id}/action`, 'POST', { action: 'approve', admin_password: password })
      await onChanged(`Withdrawal ${item.reference ?? ''} approved. It is ready to send.`)
    },
  })

  const confirmReview = (item: TronItem) => act({
    title: 'Confirm manual review',
    description: `${reviewLabels[item.review_reason ?? ''] ?? 'Manual review required'}. Confirming lets this payout continue.`,
    confirmLabel: 'Confirm review',
    execute: async (password) => {
      await sendJson(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', { action: 'confirm', admin_password: password })
      await onChanged(item.withdrawal_status === 'approved' ? 'Review confirmed. You can send the TRX now.' : 'Review confirmed. Approve the withdrawal next.')
    },
  })

  const send = (item: TronItem, title: string) => act({
    title,
    description: `Broadcast ${item.final_trx_sun ? formatTrx(item.final_trx_sun) : 'the quoted'} TRX to ${shortenTronAddress(item.address)}. The exact signed transaction is reused if a retry is needed.`,
    confirmLabel: 'Send TRX',
    execute: async (password) => {
      const result = await sendJson(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', { action: 'send', admin_password: password })
      const r = result.result
      if (r.status === 'sent') await onChanged(`TRX sent. TxID ${r.txid ?? ''}`)
      else await onChanged(r.message ?? 'Broadcast submitted; waiting for confirmation.')
    },
  })

  const reject = (item: TronItem) => {
    const reason = window.prompt('Rejection reason (min 3 characters)')
    if (!reason || reason.trim().length < 3) return
    act({
      title: 'Reject TRX withdrawal',
      description: 'The amount is returned to the user balance. This cannot be undone.',
      confirmLabel: 'Reject',
      execute: async (password) => {
        await sendJson(`/api/admin/withdrawals/${item.withdrawal_id}/action`, 'POST', { action: 'reject', reason: reason.trim(), admin_password: password })
        await onChanged('Withdrawal rejected and refunded.')
      },
    })
  }

  return <Card title="TRX payout queue" subtitle="New addresses and large rate moves always wait here for manual review.">
    {data.items.length === 0 ? <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No TRX payouts yet.</p> : <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[960px] text-left text-sm">
        <thead><tr className="border-b text-xs text-muted-foreground">
          <th className="p-3">Requested</th><th className="p-3">User</th><th className="p-3">Amount</th><th className="p-3">TRX</th><th className="p-3">Wallet</th><th className="p-3">Status</th><th className="p-3">Actions</th>
        </tr></thead>
        <tbody>
          {data.items.map((item) => {
            const status = item.status
            const withdrawalStatus = item.withdrawal_status ?? ''
            const stellar = item.estimate_trx_sun ? formatTrx(item.estimate_trx_sun) : null
            const finalTrx = item.final_trx_sun ? formatTrx(item.final_trx_sun) : null
            const canReject = withdrawalStatus !== 'sent' && withdrawalStatus !== 'rejected' && status !== 'cancelled' && status !== 'sent'
            return <tr key={item.id} className="border-b align-top">
              <td className="p-3 text-xs text-muted-foreground">{formatDate(item.created_at)}<br />{item.reference ?? '—'}</td>
              <td className="p-3">{item.user?.nickname ?? item.user?.email ?? '—'}</td>
              <td className="p-3">{formatNaira(item.amount_naira ?? 0)}{item.fee_naira ? <span className="block text-xs text-muted-foreground">fee {formatNaira(item.fee_naira)}</span> : null}</td>
              <td className="p-3">
                {status === 'sent' || status === 'sending' || status === 'failed'
                  ? <span className="font-semibold">{finalTrx ?? stellar ?? '—'}{finalTrx || stellar ? ' TRX' : ''}</span>
                  : stellar
                    ? <span className={status === 'manual_review' ? 'text-xs text-muted-foreground' : 'font-semibold'}>≈ {stellar} TRX</span>
                    : finalTrx
                      ? <span className="font-semibold">{finalTrx} TRX</span>
                      : <span className="text-muted-foreground">—</span>}
                {finalTrx && stellar && finalTrx !== stellar && status !== 'sent' && status !== 'sending' && status !== 'failed'
                  ? <span className="block text-xs text-muted-foreground">Latest quote: {finalTrx} TRX</span>
                  : null}
                {item.final_ngn_per_trx_micro ? <span className="block text-xs text-muted-foreground">@ ₦{formatMicro(item.final_ngn_per_trx_micro)}</span> : null}
              </td>
              <td className="p-3">
                <span className="font-mono text-xs" title={item.address}>{shortenTronAddress(item.address)}</span>
                {item.is_new_address && <Badge className="ml-1 border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300">NEW</Badge>}
                {!item.payable_here && <span className="block text-[11px] text-destructive">Not payable on this deployment ({item.network})</span>}
              </td>
              <td className="p-3">
                <Badge className={`border ${statusTone[status] ?? ''}`}>{status.replaceAll('_', ' ')}</Badge>
                {item.review_reason && <p className="mt-1 max-w-52 text-xs text-amber-700 dark:text-amber-300">{reviewLabels[item.review_reason] ?? item.review_reason}</p>}
                {item.last_error && <p className="mt-1 max-w-52 text-xs text-destructive" title={item.last_error}>{item.last_error}</p>}
                {item.txid && <a className="mt-1 block font-mono text-[11px] text-primary underline" href={explorerUrl(item.network, item.txid)} target="_blank" rel="noreferrer noopener" title={item.txid}>{item.txid.slice(0, 10)}…</a>}
              </td>
              <td className="p-3">
                <div className="flex flex-wrap gap-2">
                  {status === 'awaiting_approval' && withdrawalStatus === 'pending' && <Button size="sm" onClick={() => approve(item)}>Approve</Button>}
                  {status === 'manual_review' && <Button size="sm" onClick={() => confirmReview(item)}>Confirm review</Button>}
                  {(status === 'approved' || (status === 'failed' && withdrawalStatus === 'failed')) && <Button size="sm" onClick={() => send(item, status === 'failed' ? 'Retry and send TRX' : 'Send TRX')}>Send TRX</Button>}
                  {status === 'sending' && <Button size="sm" variant="outline" onClick={() => send(item, 'Check broadcast status')}>Check status</Button>}
                  {canReject && <Button size="sm" variant="ghost" onClick={() => reject(item)}>Reject</Button>}
                </div>
              </td>
            </tr>
          })}
        </tbody>
      </table>
    </div>}
  </Card>
}
