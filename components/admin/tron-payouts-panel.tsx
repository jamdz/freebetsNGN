'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { Button } from '@/components/ui/button'
import { BalanceCard } from './tron/balance-card'
import { BatchLogCard } from './tron/batch-log-card'
import { BlocklistCard } from './tron/blocklist-card'
import { KillSwitchCard } from './tron/kill-switch-card'
import { LimitsCard } from './tron/limits-card'
import { ModeCard } from './tron/mode-card'
import { PayoutQueue } from './tron/payout-queue'
import { RateCard } from './tron/rate-card'
import { WalletCard } from './tron/wallet-card'
import { fetchAdminJson } from './tron/api'
import { TronAlert, TronCard, TronPill } from './tron/card'
import { SensitiveActionDialog, type SensitiveAction } from './tron/sensitive-action-dialog'
import type { BalanceResponse, Overview, SettingsResponse, WalletResponse } from './tron/types'

export function TronPayoutsPanel({ audit }: { audit: (action: string, target: string) => void }) {
  const overview = useSWR<Overview>('/api/admin/tron/overview', fetchAdminJson, { refreshInterval: 30_000 })
  const wallet = useSWR<WalletResponse>('/api/admin/tron/wallet', fetchAdminJson)
  const settings = useSWR<SettingsResponse>('/api/admin/tron/settings', fetchAdminJson)
  const balance = useSWR<BalanceResponse>(wallet.data?.wallet.configured ? '/api/admin/tron/balance' : null, fetchAdminJson, { refreshInterval: 60_000 })
  const [pending, setPending] = useState<SensitiveAction | null>(null)
  const [toast, setToast] = useState('')

  const notify = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast((current) => (current === message ? '' : current)), 8000)
  }

  const refreshAll = async () => {
    await Promise.allSettled([overview.mutate(), wallet.mutate(), settings.mutate(), balance.mutate()])
  }

  const data = overview.data
  const walletData = wallet.data
  const settingsData = settings.data
  const current = settingsData?.settings

  if (overview.error && !data) {
    return <div className="space-y-3">
      <p className="text-sm text-destructive">Unable to load TRX Payouts: {overview.error.message}</p>
      <Button variant="outline" onClick={() => void overview.mutate()}>Retry</Button>
    </div>
  }

  const strictError = (wallet.error as Error | undefined) ?? (settings.error as Error | undefined)
  const strictBlocked = !walletData && !settingsData && Boolean(wallet.error || settings.error)
  const strictLoading = !walletData && !settingsData && !strictBlocked
  const network = walletData?.network ?? data?.network ?? null
  const testnet = walletData?.testnet ?? data?.testnet ?? false
  const mainnetAllowed = walletData?.mainnet_allowed ?? data?.mainnetAllowed ?? false
  const paused = Boolean(current?.paused ?? data?.settings?.paused ?? true)

  return <section className="max-w-6xl space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-primary">Admin console</p>
        <h1 className="font-display text-2xl font-bold text-foreground">TRX Payouts</h1>
        <p className="text-sm text-muted-foreground">Wallet vault, rate source, limits and payout controls. Native TRX only — no tokens and no smart-contract calls.</p>
      </div>
      <div className="flex items-center gap-2">
        <TronPill tone={testnet ? 'warning' : 'primary'}>{testnet ? 'TESTNET · Nile' : 'MAINNET'}</TronPill>
        <Button variant="outline" size="sm" onClick={() => void refreshAll()}>Refresh</Button>
      </div>
    </div>

    {testnet && <div role="status" className="flex items-center gap-3 rounded-xl border border-primary/50 bg-primary/10 px-4 py-3 text-sm font-semibold text-foreground">
      <span className="inline-block size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
      <span>TESTNET · Nile — payouts on this deployment move test TRX only. Real mainnet payouts run only on Vercel Production.</span>
    </div>}

    {(data?.networkConfigError || walletData?.network_config_error) && <TronAlert>TRON_NETWORK is set to an unknown value. It must be &quot;nile&quot; or &quot;mainnet&quot;.</TronAlert>}
    {network === 'mainnet' && !mainnetAllowed && <TronAlert>Mainnet wallet operations are blocked here. They only work in Vercel Production.</TronAlert>}
    {walletData && !walletData.wallet.configured && <TronAlert tone="warning">No payout wallet key is set. TRX payouts stay blocked until a key is added in the Wallet card and the kill switch is turned off.</TronAlert>}
    {walletData && !walletData.encryption_configured && <TronAlert>WALLET_ENCRYPTION_KEY is missing or invalid on this deployment. Wallet keys cannot be stored until it is set.</TronAlert>}
    {toast && <TronAlert tone="info">{toast}</TronAlert>}

    {strictLoading && <div className="grid gap-4 lg:grid-cols-2">
      <div className="h-60 animate-pulse rounded-xl bg-muted" />
      <div className="h-60 animate-pulse rounded-xl bg-muted" />
    </div>}

    {strictBlocked && <TronCard title="Vault controls locked" subtitle="Wallet, balance, mode, limits and kill switch need a full admin session.">
      <TronAlert tone="warning">{strictError?.message ?? 'Vault controls are unavailable for this session.'}</TronAlert>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">Sign in to the admin console on the deployed (Production) site as an admin with an authenticator app enrolled. Reads need that session; every change also needs your admin password and a fresh 6-digit code.</p>
    </TronCard>}

    {walletData && settingsData && <>
      <div className="grid gap-4 lg:grid-cols-2">
        <BalanceCard wallet={walletData} balance={balance.data ?? null} error={(balance.error as Error | undefined)?.message ?? null} onRefresh={() => void balance.mutate()} />
        <WalletCard data={walletData} balance={balance.data ?? null} ask={setPending} onRefresh={refreshAll} notify={notify} audit={audit} />
        <ModeCard data={settingsData} balance={balance.data ?? null} ask={setPending} onRefresh={refreshAll} notify={notify} audit={audit} />
        <KillSwitchCard data={settingsData} ask={setPending} onRefresh={refreshAll} notify={notify} audit={audit} />
        <RateCard
          key={`${current?.updated_at}-${current?.rate_mode}-${current?.manual_trx_usd_micro}-${current?.manual_ngn_per_usd_micro}-${current?.markup_pct}-${current?.rate_max_age_minutes}-${current?.explorer_base}`}
          data={settingsData}
          rate={balance.data?.rate ?? data?.rate ?? null}
          rateError={balance.data?.rate_error ?? data?.rateError ?? null}
          ask={setPending}
          onRefresh={refreshAll}
          notify={notify}
          audit={audit}
        />
        <LimitsCard key={`${current?.updated_at}`} data={settingsData} ask={setPending} onRefresh={refreshAll} notify={notify} audit={audit} />
      </div>
    </>}

    {data ? <>
      <PayoutQueue data={data} paused={paused} onChanged={async (message) => { notify(message); await refreshAll() }} />
      <BatchLogCard data={data} />
      <BlocklistCard data={data} ask={setPending} audit={audit} onChanged={async (message) => { notify(message); await refreshAll() }} />
    </> : !overview.error && <div className="h-48 animate-pulse rounded-xl bg-muted" />}

    <SensitiveActionDialog action={pending} onClose={() => setPending(null)} />
  </section>
}
