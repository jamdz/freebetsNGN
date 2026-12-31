'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export type SensitiveAction = {
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
  /** Extra facts shown before confirming, e.g. limits and balance for automatic payouts. */
  details?: string[]
  phrase?: { expected: string; label: string }
  reason?: { label: string; placeholder?: string; required?: boolean; minLength?: number }
  run: (credentials: { password: string; totp: string; reason: string }) => Promise<void>
}

type Props = {
  action: SensitiveAction | null
  onClose: () => void
  onDone?: () => void
}

export function SensitiveActionDialog({ action, onClose, onDone }: Props) {
  const [password, setPassword] = useState('')
  const [totp, setTotp] = useState('')
  const [phrase, setPhrase] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setPassword('')
    setTotp('')
    setPhrase('')
    setReason('')
    setError('')
  }, [action])

  function close() {
    if (busy) return
    setPassword('')
    setTotp('')
    setPhrase('')
    setReason('')
    setError('')
    onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!action) return
    if (action.phrase && phrase.trim() !== action.phrase.expected) {
      setError(`Type ${action.phrase.expected} exactly to continue.`)
      return
    }
    const reasonText = reason.replace(/\s+/g, ' ').trim()
    if (action.reason?.required && reasonText.length < (action.reason.minLength ?? 1)) {
      setError(`${action.reason.label} is required${action.reason.minLength && action.reason.minLength > 1 ? ` (at least ${action.reason.minLength} characters)` : ''}.`)
      return
    }
    setBusy(true)
    setError('')
    try {
      await action.run({ password, totp: totp.trim(), reason: reasonText })
      setPassword('')
      setTotp('')
      setPhrase('')
      setReason('')
      onDone?.()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to confirm this action')
    } finally {
      setBusy(false)
    }
  }

  const phraseReady = !action?.phrase || phrase.trim() === action.phrase.expected
  const totpReady = /^\d{6}$/.test(totp.trim())
  const reasonText = reason.replace(/\s+/g, ' ').trim()
  const reasonReady = !action?.reason?.required || reasonText.length >= (action.reason.minLength ?? 1)

  return <Dialog open={Boolean(action)} onOpenChange={(open) => { if (!open) close() }}>
    <DialogContent showCloseButton={!busy}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>{action?.title ?? ''}</DialogTitle>
          <DialogDescription>{action?.description ?? ''}</DialogDescription>
        </DialogHeader>

        {action?.details && action.details.length > 0 && <ul className="list-disc space-y-1 rounded-lg border border-border bg-muted/40 py-3 pl-7 pr-3 text-sm leading-relaxed text-foreground">
          {action.details.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
        </ul>}

        {action?.phrase && <div className="flex flex-col gap-2">
          <label htmlFor="tron-confirm-phrase" className="text-sm font-medium">{action.phrase.label}</label>
          <input
            id="tron-confirm-phrase"
            className="h-10 rounded-lg border border-border bg-background px-3 font-mono text-sm"
            autoComplete="off"
            spellCheck={false}
            value={phrase}
            onChange={(event) => setPhrase(event.target.value)}
            placeholder={action.phrase.expected}
          />
        </div>}

        {action?.reason && <div className="flex flex-col gap-2">
          <label htmlFor="tron-confirm-reason" className="text-sm font-medium">{action.reason.label}</label>
          <textarea
            id="tron-confirm-reason"
            className="min-h-20 rounded-lg border border-border bg-background px-3 py-2 text-sm"
            maxLength={500}
            placeholder={action.reason.placeholder}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>}

        <div className="flex flex-col gap-2">
          <label htmlFor="tron-confirm-password" className="text-sm font-medium">Admin password</label>
          <input
            id="tron-confirm-password"
            type="password"
            required
            autoComplete="current-password"
            className="h-10 rounded-lg border border-border bg-background px-3 text-sm"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="tron-confirm-totp" className="text-sm font-medium">Authenticator code</label>
          <input
            id="tron-confirm-totp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            className="h-10 w-40 rounded-lg border border-border bg-background px-3 font-mono text-lg tracking-[.35em]"
            placeholder="000000"
            value={totp}
            onChange={(event) => setTotp(event.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          <p className="text-xs text-muted-foreground">This action needs a fresh password and a 6-digit code from your authenticator app.</p>
        </div>

        {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">{error}</p>}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
          <Button type="submit" variant={action?.danger ? 'destructive' : 'default'} disabled={busy || !password || !totpReady || !phraseReady || !reasonReady}>
            {busy ? 'Verifying…' : action?.confirmLabel ?? 'Confirm'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
