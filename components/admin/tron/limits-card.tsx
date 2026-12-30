'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatTrx, parseDecimalToMicro } from '@/lib/tron/amount'
import { sendAdminJson } from './api'
import { TronCard, inputClass, labelClass } from './card'
import type { SensitiveAction } from './sensitive-action-dialog'
import type { SettingsResponse } from './types'

const MAX_SUN = 9_000_000_000_000_000n
const MAX_NAIRA = 1_000_000_000_000

type Props = {
  data: SettingsResponse
  ask: (action: SensitiveAction) => void
  onRefresh: () => Promise<void>
  notify: (message: string) => void
  audit: (action: string, target: string) => void
}

function parseWholeNaira(value: string): { ok: true; value: number | null } | { ok: false } {
  const raw = value.trim()
  if (!raw) return { ok: true, value: null }
  if (!/^\d+$/.test(raw)) return { ok: false }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_NAIRA) return { ok: false }
  return { ok: true, value: parsed }
}

function parseTrxToSun(value: string): { ok: true; value: number } | { ok: false } {
  const micro = parseDecimalToMicro(value.trim())
  if (micro === null || micro < 0n || micro > MAX_SUN) return { ok: false }
  return { ok: true, value: Number(micro) }
}

export function LimitsCard({ data, ask, onRefresh, notify, audit }: Props) {
  const settings = data.settings
  const [maxPer, setMaxPer] = useState(settings?.max_per_withdrawal_ngn !== null && settings?.max_per_withdrawal_ngn !== undefined ? String(settings.max_per_withdrawal_ngn) : '')
  const [perUser, setPerUser] = useState(settings?.per_user_daily_ngn !== null && settings?.per_user_daily_ngn !== undefined ? String(settings.per_user_daily_ngn) : '')
  const [globalDaily, setGlobalDaily] = useState(settings?.global_daily_ngn !== null && settings?.global_daily_ngn !== undefined ? String(settings.global_daily_ngn) : '')
  const [reviewAt, setReviewAt] = useState(settings?.review_threshold_ngn !== null && settings?.review_threshold_ngn !== undefined ? String(settings.review_threshold_ngn) : '')
  const [batchSize, setBatchSize] = useState(String(settings?.batch_max_items ?? 5))
  const [feeBuffer, setFeeBuffer] = useState(settings ? formatTrx(settings.fee_buffer_sun) : '')
  const [lowAlert, setLowAlert] = useState(settings ? formatTrx(settings.low_trx_alert_sun) : '')
  const [deviation, setDeviation] = useState(String(settings?.deviation_pct ?? 10))
  const [localError, setLocalError] = useState('')

  if (!settings) return null

  const save = () => {
    setLocalError('')
    const maxPerResult = parseWholeNaira(maxPer)
    const perUserResult = parseWholeNaira(perUser)
    const globalResult = parseWholeNaira(globalDaily)
    const reviewResult = parseWholeNaira(reviewAt)
    if (!maxPerResult.ok) { setLocalError('Max per withdrawal must be a whole naira amount, or blank for no cap.'); return }
    if (!perUserResult.ok) { setLocalError('Per-user daily limit must be a whole naira amount, or blank.'); return }
    if (!globalResult.ok) { setLocalError('Global daily limit must be a whole naira amount, or blank.'); return }
    if (!reviewResult.ok) { setLocalError('Manual review threshold must be a whole naira amount, or blank.'); return }
    const batch = Number(batchSize)
    if (!Number.isInteger(batch) || batch < 1 || batch > 100) { setLocalError('Batch size must be between 1 and 100.'); return }
    const feeResult = parseTrxToSun(feeBuffer)
    if (!feeResult.ok) { setLocalError('Fee buffer must be a TRX amount with up to 6 decimals.'); return }
    const lowResult = parseTrxToSun(lowAlert)
    if (!lowResult.ok) { setLocalError('Low balance alert must be a TRX amount with up to 6 decimals.'); return }
    const dev = Math.round(Number(deviation) * 100) / 100
    if (!Number.isFinite(dev) || dev < 0 || dev > 100) { setLocalError('Deviation must be between 0% and 100%.'); return }

    ask({
      title: 'Save TRX payout limits',
      description: 'Limits are enforced on every TRX withdrawal request. Blank NGN limits mean no cap.',
      confirmLabel: 'Save limits',
      run: async ({ password, totp }) => {
        await sendAdminJson('/api/admin/tron/settings', 'PUT', {
          admin_password: password,
          totp_code: totp,
          settings: {
            max_per_withdrawal_ngn: maxPerResult.value,
            per_user_daily_ngn: perUserResult.value,
            global_daily_ngn: globalResult.value,
            review_threshold_ngn: reviewResult.value,
            batch_max_items: batch,
            fee_buffer_sun: feeResult.value,
            low_trx_alert_sun: lowResult.value,
            deviation_pct: dev,
          },
        })
        audit('update_tron_settings', 'limits')
        notify('TRX payout limits saved.')
        await onRefresh()
      },
    })
  }

  return <TronCard title="Limits and controls" subtitle="Withdrawal caps in naira, review threshold, batch size, fee buffer and balance alerts.">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={labelClass}><span>Max per withdrawal ({'\u20a6'})</span>
        <input className={inputClass} inputMode="numeric" placeholder="No cap" value={maxPer} onChange={(event) => setMaxPer(event.target.value)} />
      </label>
      <label className={labelClass}><span>Per-user daily limit ({'\u20a6'})</span>
        <input className={inputClass} inputMode="numeric" placeholder="No cap" value={perUser} onChange={(event) => setPerUser(event.target.value)} />
      </label>
      <label className={labelClass}><span>Global daily limit ({'\u20a6'})</span>
        <input className={inputClass} inputMode="numeric" placeholder="No cap" value={globalDaily} onChange={(event) => setGlobalDaily(event.target.value)} />
      </label>
      <label className={labelClass}><span>Manual review at or above ({'\u20a6'})</span>
        <input className={inputClass} inputMode="numeric" placeholder="Off" value={reviewAt} onChange={(event) => setReviewAt(event.target.value)} />
      </label>
      <label className={labelClass}><span>Batch size (1–100)</span>
        <input className={inputClass} type="number" min={1} max={100} value={batchSize} onChange={(event) => setBatchSize(event.target.value)} />
      </label>
      <label className={labelClass}><span>Rate move for review (%)</span>
        <input className={inputClass} type="number" min={0} max={100} step="0.1" value={deviation} onChange={(event) => setDeviation(event.target.value)} />
      </label>
      <label className={labelClass}><span>Fee buffer (TRX)</span>
        <input className={inputClass} inputMode="decimal" placeholder="e.g. 1.5" value={feeBuffer} onChange={(event) => setFeeBuffer(event.target.value)} />
        <span className="mt-1 text-xs font-normal text-muted-foreground">Held on top of the amount and live chain fees before a send is allowed.</span>
      </label>
      <label className={labelClass}><span>Low balance alert (TRX)</span>
        <input className={inputClass} inputMode="decimal" placeholder="e.g. 10" value={lowAlert} onChange={(event) => setLowAlert(event.target.value)} />
      </label>
    </div>

    {localError && <p role="alert" className="mt-3 text-sm text-destructive">{localError}</p>}

    <div className="mt-4 flex flex-wrap items-center gap-3">
      <Button onClick={save}>Save limits</Button>
      <span className="text-xs text-muted-foreground">Last saved {settings.updated_by ? `by ${settings.updated_by}` : 'by an admin'}</span>
    </div>
  </TronCard>
}
