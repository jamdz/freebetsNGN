'use client'
import { useMemo, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { Coins, FlaskConical, Info, Phone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatNaira } from '@/lib/format'
import { formatMicro, formatTrx, quoteSunForNaira } from '@/lib/tron/amount'
import { TRON_ADDRESS_PATTERN } from '@/lib/tron/constants'

type Method = 'airtime' | 'tron'
const fetcher = (url: string) => fetch(url).then((r) => r.json())
const networks = ['MTN', 'Airtel', 'Glo', '9mobile'] as const
const NATIVE_TRX_CONFIRMATION = 'Native TRX on the TRON network only. A wrong address means permanent loss.'

type TronInfo = {
  enabled: boolean
  network: 'nile' | 'mainnet' | null
  testnet: boolean
  rate: { ngn_per_trx_micro: number; usd_per_trx_micro: number | null; source: string; at: string } | null
  error?: string
}

function tronRateLabel(tron: TronInfo | undefined) {
  if (!tron?.rate) return 'Rate unavailable'
  return `\u20a6${formatMicro(tron.rate.ngn_per_trx_micro)} per TRX`
}

export function WithdrawalCenter() {
  const { data, mutate } = useSWR('/api/rewards', fetcher)
  const { mutate: mutateCache } = useSWRConfig()
  const [method, setMethod] = useState<Method>('airtime')
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const rules = data?.rules
  const tron: TronInfo | undefined = data?.tron
  const tronTabVisible = Boolean(tron?.enabled)
  const activeMethod: Method = method === 'tron' && tronTabVisible ? 'tron' : 'airtime'

  const summary = data?.summary ?? {}
  const available = Number(summary.available ?? summary.total_available ?? 0)
  const promo = Number(summary.available_promo ?? 0)
  const balance = activeMethod === 'airtime' ? available + promo : available
  const minAmount = Number(activeMethod === 'airtime' ? rules?.minAirtimeNaira ?? 0 : rules?.minCashNaira ?? 0)
  const fee = Number(rules?.cashFeeNaira ?? 0)
  const needed = activeMethod === 'airtime' ? minAmount : minAmount + fee
  const qualified = Boolean(data?.qualified)
  const tronReady = activeMethod === 'tron' && tronTabVisible && Boolean(tron?.rate)
  const disabled = !data || Boolean(rules?.paused) || !qualified || (activeMethod === 'tron' && !tronReady) || balance < needed

  const status = rules?.paused
    ? 'Withdrawals paused'
    : !qualified
      ? 'Not qualified'
      : activeMethod === 'tron' && !tronTabVisible
        ? 'TRX withdrawals are unavailable'
        : activeMethod === 'tron' && !tron?.rate
          ? (tron?.error ?? 'TRX rate unavailable')
          : balance < needed
            ? `Below minimum ${formatNaira(minAmount)}${activeMethod === 'tron' && fee > 0 ? ` + ${formatNaira(fee)} fee` : ''}`
            : 'Ready to withdraw'

  const switchMethod = (next: Method) => {
    setMethod(next)
    setError('')
    setNotice('')
  }

  return <section className="rounded-3xl border bg-card p-5 shadow-sm">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <p className="text-sm font-semibold text-primary">Withdrawal center</p>
        <h2 className="mt-1 font-display text-2xl font-black">Move your reward credits</h2>
      </div>
      <div className="flex rounded-xl bg-muted p-1" role="tablist" aria-label="Withdrawal method">
        <button
          role="tab"
          aria-selected={activeMethod === 'airtime'}
          onClick={() => switchMethod('airtime')}
          className={`rounded-lg px-3 py-2 text-sm font-bold ${activeMethod === 'airtime' ? 'bg-background shadow-sm' : ''}`}
        >
          <Phone className="mr-1 inline size-4" />Airtime
        </button>
        {tronTabVisible && <button
          role="tab"
          aria-selected={activeMethod === 'tron'}
          onClick={() => switchMethod('tron')}
          className={`rounded-lg px-3 py-2 text-sm font-bold ${activeMethod === 'tron' ? 'bg-background shadow-sm' : ''}`}
        >
          <Coins className="mr-1 inline size-4" />TRX (TRON)
        </button>}
      </div>
    </div>

    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <div className="rounded-2xl border border-primary/30 bg-primary/10 p-4">
        <p className="text-sm text-muted-foreground">Withdrawable by airtime</p>
        <p className="mt-1 text-3xl font-black">{formatNaira(available + promo)}</p>
      </div>
      {tronTabVisible ? <div className="rounded-2xl border p-4">
        <p className="text-sm text-muted-foreground">Withdrawable by TRX (TRON)</p>
        <p className="mt-1 text-3xl font-black">{formatNaira(available)}</p>
        <p className="text-xs text-muted-foreground">Fee {formatNaira(fee)} · {tronRateLabel(tron)}</p>
      </div> : <div className="rounded-2xl border border-dashed p-4">
        <p className="text-sm text-muted-foreground">TRX (TRON) payouts</p>
        <p className="mt-1 text-base font-bold text-muted-foreground">Unavailable right now</p>
        <p className="text-xs text-muted-foreground">Airtime withdrawals are still available.</p>
      </div>}
    </div>

    {tronTabVisible && tron?.testnet && <p className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-700 dark:text-amber-300">
      <FlaskConical className="size-4 shrink-0" />TESTNET — TRX payouts are sent on the TRON Nile test network.
    </p>}

    {notice && <p className="mt-3 flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-sm">
      <Info className="mt-0.5 size-4 shrink-0" /><span>{notice}</span>
    </p>}

    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">{status}</p>
      <Button disabled={disabled} onClick={() => { setError(''); setOpen(true) }}>Request withdrawal</Button>
    </div>

    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{activeMethod === 'tron' ? 'TRX (TRON) withdrawal' : 'Airtime withdrawal'}</DialogTitle>
          <DialogDescription>
            {activeMethod === 'tron'
              ? 'Your cash balance is paid out as native TRX to the wallet address you enter. Every TRX payout is reviewed by our team before it is sent.'
              : 'Use the saved wallet balance. Requests are protected by idempotency.'}
          </DialogDescription>
        </DialogHeader>
        {activeMethod === 'tron' && tron?.testnet && <p className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
          <FlaskConical className="size-4 shrink-0" />TESTNET — this payout uses test TRX from the Nile network.
        </p>}
        <WithdrawalForm
          method={activeMethod}
          data={data}
          onError={setError}
          onSuccess={(result) => {
            setOpen(false)
            if (activeMethod === 'tron') {
              setNotice(result?.tron?.is_new_address
                ? 'TRX payout requested. This is a new wallet address for your account, so our team will review it before it is sent — check your email.'
                : 'TRX payout requested. Every TRX payout is reviewed by our team before it is sent.')
            }
            void mutate()
            void mutateCache('/api/wallet/balance')
          }}
        />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  </section>
}

function WithdrawalForm({ method, data, onError, onSuccess }: { method: Method; data: any; onError: (value: string) => void; onSuccess: (result: any) => void }) {
  const [amount, setAmount] = useState('')
  const [network, setNetwork] = useState('MTN')
  const [phone, setPhone] = useState('')
  const [address, setAddress] = useState('')
  const [confirmedNative, setConfirmedNative] = useState(false)
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const rules = data?.rules
  const tron: TronInfo | undefined = data?.tron

  const wholeNaira = /^\d+$/.test(amount.trim()) ? Number(amount.trim()) : null

  const estimate = useMemo(() => {
    if (method !== 'tron' || !tron?.rate || wholeNaira === null || wholeNaira <= 0) return null
    try {
      return quoteSunForNaira(BigInt(wholeNaira), BigInt(tron.rate.ngn_per_trx_micro))
    } catch {
      return null
    }
  }, [wholeNaira, method, tron?.rate])

  const addressLooksValid = TRON_ADDRESS_PATTERN.test(address.trim())
  const tronReadyToSubmit = wholeNaira !== null && wholeNaira > 0 && addressLooksValid && confirmedNative

  const submit = async () => {
    if (busy) return
    setBusy(true)
    onError('')
    const headers = { 'content-type': 'application/json', 'Idempotency-Key': idempotencyKey }
    const body = method === 'airtime'
      ? { method, amount: Number(amount), network, phone_number: phone }
      : { method: 'tron', amount_ngn: wholeNaira, address: address.trim(), confirmed_native_trx: true }
    try {
      const response = await fetch('/api/withdrawals', { method: 'POST', headers, body: JSON.stringify(body) })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        onError(payload.error ?? 'Unable to submit withdrawal')
        return
      }
      setIdempotencyKey(crypto.randomUUID())
      onSuccess(payload)
    } catch {
      onError('Unable to submit withdrawal. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-3">
    {method === 'tron' && <label className="block text-sm font-medium">
      <span>TRON (TRX) wallet address</span>
      <input
        className="mt-1 h-10 w-full rounded-lg border bg-background px-3 font-mono text-sm"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        placeholder="Starts with T — 34 characters"
        value={address}
        onChange={(event) => setAddress(event.target.value)}
      />
      {address.length > 0 && !addressLooksValid && <p className="mt-1 text-xs text-destructive">Enter a valid TRON address. It starts with T and is 34 characters long.</p>}
    </label>}

    <label className="block text-sm font-medium">
      <span>Amount (NGN)</span>
      <input
        className="mt-1 h-10 w-full rounded-lg border bg-background px-3"
        inputMode="numeric"
        type="number"
        min={1}
        step={1}
        placeholder={`Minimum ${formatNaira(method === 'airtime' ? rules?.minAirtimeNaira ?? 0 : (rules?.minCashNaira ?? 0) + (rules?.cashFeeNaira ?? 0))}`}
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
      />
    </label>

    {method === 'airtime' ? <>
      <label className="block text-sm font-medium">
        <span>Network</span>
        <select className="mt-1 h-10 w-full rounded-lg border bg-background px-3" value={network} onChange={(event) => setNetwork(event.target.value)}>
          {networks.map((item) => <option key={item}>{item}</option>)}
        </select>
      </label>
      <label className="block text-sm font-medium">
        <span>Phone number</span>
        <input className="mt-1 h-10 w-full rounded-lg border bg-background px-3" inputMode="tel" autoComplete="tel" placeholder="08012345678" value={phone} onChange={(event) => setPhone(event.target.value)} />
      </label>
    </> : <>
      <div className="rounded-xl border bg-muted/40 px-3 py-2 text-sm">
        {estimate !== null
          ? <p className="font-semibold">Estimated payout: ≈ {formatTrx(estimate)} TRX</p>
          : <p className="font-semibold">{tron?.rate ? 'Enter a whole-naira amount to see the TRX estimate.' : 'TRX rate is unavailable right now.'}</p>}
        <p className="mt-1 text-xs text-muted-foreground">
          Rate {tronRateLabel(tron)}. This is an estimate; the final TRX amount is fixed when sent.
        </p>
      </div>

      <label className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0"
          checked={confirmedNative}
          onChange={(event) => setConfirmedNative(event.target.checked)}
        />
        <span>{NATIVE_TRX_CONFIRMATION}</span>
      </label>
    </>}

    <Button
      className="w-full"
      disabled={busy || !amount || (method === 'tron' ? !tronReadyToSubmit : false)}
      onClick={() => void submit()}
    >
      {busy ? 'Submitting…' : method === 'tron' ? 'Request TRX payout' : 'Submit withdrawal'}
    </Button>
  </div>
}
