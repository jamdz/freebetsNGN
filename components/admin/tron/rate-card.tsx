'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatMicro, parseDecimalToMicro } from '@/lib/tron/amount'
import { formatDate, sendAdminJson } from './api'
import { TronAlert, TronCard, TronPill, inputClass, labelClass } from './card'
import type { SensitiveAction } from './sensitive-action-dialog'
import type { RateInfo, SettingsResponse } from './types'

type Props = {
  data: SettingsResponse
  rate: RateInfo | null
  rateError: string | null
  ask: (action: SensitiveAction) => void
  onRefresh: () => Promise<void>
  notify: (message: string) => void
  audit: (action: string, target: string) => void
}

function isValidExplorer(value: string): boolean {
  const raw = value.trim()
  if (!raw) return true
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

export function RateCard({ data, rate, rateError, ask, onRefresh, notify, audit }: Props) {
  const settings = data.settings
  const [mode, setMode] = useState<'manual' | 'api'>(settings?.rate_mode ?? 'manual')
  const [trxUsd, setTrxUsd] = useState(settings?.manual_trx_usd_micro ? formatMicro(settings.manual_trx_usd_micro) : '')
  const [ngnPerUsd, setNgnPerUsd] = useState(settings?.manual_ngn_per_usd_micro ? formatMicro(settings.manual_ngn_per_usd_micro) : '')
  const [markupPct, setMarkupPct] = useState(String(settings?.markup_pct ?? 0))
  const [maxAge, setMaxAge] = useState(String(settings?.rate_max_age_minutes ?? 15))
  const [explorerBase, setExplorerBase] = useState(settings?.explorer_base ?? '')
  const [localError, setLocalError] = useState('')

  if (!settings) return null

  const save = () => {
    setLocalError('')
    const trxUsdMicro = trxUsd.trim() ? parseDecimalToMicro(trxUsd.trim()) : null
    const ngnPerUsdMicro = ngnPerUsd.trim() ? parseDecimalToMicro(ngnPerUsd.trim()) : null
    if (trxUsd.trim() && (!trxUsdMicro || trxUsdMicro <= 0n)) { setLocalError('Enter a valid TRX price in USD (up to 6 decimals).'); return }
    if (ngnPerUsd.trim() && (!ngnPerUsdMicro || ngnPerUsdMicro <= 0n)) { setLocalError('Enter a valid NGN per USD rate (up to 6 decimals).'); return }
    if (mode === 'manual' && (!trxUsdMicro || !ngnPerUsdMicro)) { setLocalError('Manual rate mode needs both the TRX/USD price and the NGN per USD rate.'); return }
    const markup = Math.round(Number(markupPct) * 100) / 100
    if (!Number.isFinite(markup) || markup < 0 || markup > 50) { setLocalError('Markup must be between 0% and 50%.'); return }
    const age = Number(maxAge)
    if (!Number.isInteger(age) || age < 1 || age > 1440) { setLocalError('Max rate age must be between 1 and 1440 minutes.'); return }
    if (!isValidExplorer(explorerBase)) { setLocalError('Explorer base must be an https URL.'); return }

    ask({
      title: 'Save TRX rate settings',
      description: 'Controls where the TRX rate comes from and the markup applied to user quotes.',
      confirmLabel: 'Save rate settings',
      run: async ({ password, totp }) => {
        await sendAdminJson('/api/admin/tron/settings', 'PUT', {
          admin_password: password,
          totp_code: totp,
          settings: {
            rate_mode: mode,
            manual_trx_usd_micro: trxUsdMicro ? Number(trxUsdMicro) : null,
            manual_ngn_per_usd_micro: ngnPerUsdMicro ? Number(ngnPerUsdMicro) : null,
            markup_pct: markup,
            rate_max_age_minutes: age,
            explorer_base: explorerBase.trim() || null,
          },
        })
        audit('update_tron_settings', 'rate')
        notify('TRX rate settings saved.')
        await onRefresh()
      },
    })
  }

  const refreshRate = () => ask({
    title: 'Refresh the live TRX rate',
    description: `Fetches a fresh TRX/USD and USD/NGN quote, appends it to fx_rate_log and replaces the cached API rate.`,
    confirmLabel: 'Refresh rate',
    run: async ({ password, totp }) => {
      const result = await sendAdminJson<{ rate: RateInfo }>('/api/admin/tron/rate/refresh', 'POST', { admin_password: password, totp_code: totp })
      audit('refresh_tron_rate', 'fx_rate_log')
      notify(`Rate refreshed: 1 TRX = \u20a6${formatMicro(result.rate.ngn_per_trx_micro)}.`)
      await onRefresh()
    },
  })

  return <TronCard
    title="Rate source"
    subtitle="TRX/USD and NGN/USD feed the effective NGN-per-TRX quote. API rates older than the max age are refused."
    action={<TronPill tone={rate ? 'primary' : 'danger'}>{rate ? (rate.source === 'api' ? 'API' : 'Manual') : 'No rate'}</TronPill>}
  >
    <div className="rounded-lg border border-border bg-muted/40 p-3">
      {rate ? <>
        <p className="font-mono text-xl font-semibold tabular-nums text-foreground">1 TRX = {'\u20a6'}{formatMicro(rate.ngn_per_trx_micro)}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Base {'\u20a6'}{formatMicro(rate.base_ngn_per_trx_micro)} · ${formatMicro(rate.base_usd_per_trx_micro)} per TRX · markup {rate.markup_pct}%
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">Updated {formatDate(rate.at)}{rate.source === 'api' ? ` · age ${rate.age_minutes} min` : ''}</p>
      </> : <p className="text-sm text-destructive">{rateError ?? 'No usable rate yet.'}</p>}
      {rate?.source === 'api' && rate.age_minutes > settings.rate_max_age_minutes && <div className="mt-2"><TronAlert tone="warning">The API rate is older than {settings.rate_max_age_minutes} minutes and will be refused until it is refreshed.</TronAlert></div>}
    </div>

    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-2 sm:col-span-2">
        <span className="text-sm font-medium text-foreground">Rate mode</span>
        <div className="flex flex-wrap gap-2">
          {(['manual', 'api'] as const).map((value) => <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
            className={`h-9 rounded-lg border px-4 text-sm font-medium transition-colors ${mode === value ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-background text-muted-foreground hover:bg-muted'}`}
          >{value === 'manual' ? 'Manual rates' : 'API rates'}</button>)}
        </div>
      </div>

      <label className={labelClass}><span>TRX price in USD</span>
        <input className={inputClass} inputMode="decimal" placeholder="e.g. 0.31" value={trxUsd} onChange={(event) => setTrxUsd(event.target.value)} disabled={mode !== 'manual'} />
      </label>
      <label className={labelClass}><span>NGN per USD</span>
        <input className={inputClass} inputMode="decimal" placeholder="e.g. 1500" value={ngnPerUsd} onChange={(event) => setNgnPerUsd(event.target.value)} disabled={mode !== 'manual'} />
      </label>
      <label className={labelClass}><span>Markup %</span>
        <input className={inputClass} type="number" min={0} max={50} step="0.01" value={markupPct} onChange={(event) => setMarkupPct(event.target.value)} />
      </label>
      <label className={labelClass}><span>Max rate age (minutes)</span>
        <input className={inputClass} type="number" min={1} max={1440} value={maxAge} onChange={(event) => setMaxAge(event.target.value)} />
      </label>
      <label className={`${labelClass} sm:col-span-2`}><span>Explorer base URL (optional)</span>
        <input className={inputClass} placeholder="https://tronscan.org/#/transaction/" value={explorerBase} onChange={(event) => setExplorerBase(event.target.value)} spellCheck={false} />
      </label>
    </div>

    {localError && <p role="alert" className="mt-3 text-sm text-destructive">{localError}</p>}

    <div className="mt-4 flex flex-wrap gap-2">
      <Button onClick={save}>Save rate settings</Button>
      {settings.rate_mode === 'api' && <Button variant="outline" onClick={refreshRate}>Refresh rate now</Button>}
    </div>
  </TronCard>
}
