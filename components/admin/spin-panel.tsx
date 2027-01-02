'use client'

import useSWR from 'swr'
import { useState } from 'react'
import { AlertTriangle, Download, Pause, Play, Plus, ShieldAlert, Square } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PaginationControls } from '@/components/admin/pagination-controls'
import { formatNaira } from '@/lib/format'
import { buildCreateSpinEventPayload, emptySpinEventForm, type SpinEventFormValues } from '@/lib/spin/create-event'

const fetcher = (url: string) => fetch(url).then((response) => response.json())
const fieldClass = 'h-9 w-full rounded-lg border bg-background px-3 text-sm'

export function SpinPanel({ audit }: { audit: (action: string, target: string) => void }) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [selected, setSelected] = useState('')
  const [showFraud, setShowFraud] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState<SpinEventFormValues>(emptySpinEventForm)
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)

  const list = useSWR(`/api/admin/spin/events?page=${page}&page_size=${pageSize}`, fetcher)
  const id = selected || list.data?.events?.[0]?.id
  const detail = useSWR(id ? `/api/admin/spin/events/${id}` : null, fetcher)

  const act = async (action: string) => {
    const confirmation = action === 'end' ? window.prompt('Type END to confirm') : undefined
    const response = await fetch(`/api/admin/spin/events/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, confirmation }),
    })
    if (response.ok) {
      audit(`spin_event_${action}`, id)
      void list.mutate()
      void detail.mutate()
    }
  }

  const update = <K extends keyof SpinEventFormValues>(key: K, value: SpinEventFormValues[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }))
  }

  const updatePrize = (index: number, value: string) => {
    setForm((previous) => {
      const fixedPrizes = [...previous.fixed_prizes] as SpinEventFormValues['fixed_prizes']
      fixedPrizes[index] = value
      return { ...previous, fixed_prizes: fixedPrizes }
    })
  }

  const openCreate = () => {
    setForm(emptySpinEventForm())
    setFormErrors([])
    setShowCreate(true)
  }

  const create = async () => {
    const result = buildCreateSpinEventPayload(form)
    if (!result.ok) {
      setFormErrors(result.errors)
      return
    }
    setFormErrors([])
    setSaving(true)
    try {
      const response = await fetch('/api/admin/spin/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(result.payload),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || 'Unable to create event')
      await list.mutate()
      if (body?.id) {
        setSelected(body.id)
        audit('create_spin_event', body.id)
      }
      setShowCreate(false)
    } catch (error) {
      setFormErrors([error instanceof Error ? error.message : 'Unable to create event'])
    } finally {
      setSaving(false)
    }
  }

  const event = detail.data?.event
  const monitor = detail.data?.monitor

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.18em] text-primary">Promotions</p>
          <h1 className="text-2xl font-bold">Spin the Wheel</h1>
          <p className="text-sm text-muted-foreground">Live server-backed chance-based events.</p>
        </div>
        <Button onClick={openCreate}>
          <Plus />
          Create event
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Metric label="Events" value={list.data?.pagination?.total ?? '—'} />
        <Metric label="Spins" value={monitor?.spins_count ?? '—'} />
        <Metric label="Awarded" value={monitor ? formatNaira(monitor.awarded_naira) : '—'} />
        <Metric label="Outstanding" value={formatNaira(monitor?.outstanding_to_settle ?? 0)} />
      </div>

      {list.error ? (
        <p>
          Unable to load events. <Button onClick={() => list.mutate()}>Retry</Button>
        </p>
      ) : !list.data ? (
        <div className="h-32 animate-pulse rounded bg-muted" />
      ) : (
        <>
          <section className="rounded-2xl border bg-card p-5">
            <div className="space-y-2">
              {list.data.events?.map((item: any) => (
                <button
                  className={`w-full rounded-xl border p-4 text-left ${item.id === id ? 'border-primary bg-primary/5' : ''}`}
                  key={item.id}
                  onClick={() => setSelected(item.id)}
                >
                  <div className="flex justify-between gap-3">
                    <span className="font-semibold">
                      {item.name} <Badge variant="outline">{item.status}</Badge>
                    </span>
                    <span>
                      {formatNaira(item.awarded_naira)} / {formatNaira(item.cap_naira)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.starts_at} → {item.ends_at ?? 'No end'} · {item.spins_per_user} spin/user
                  </p>
                </button>
              ))}
            </div>
            <PaginationControls
              page={list.data.pagination.page}
              pageSize={list.data.pagination.page_size}
              total={list.data.pagination.total}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size)
                setPage(1)
              }}
            />
          </section>

          {event && (
            <section className="rounded-2xl border bg-card p-5">
              <div className="flex justify-between">
                <div>
                  <h2 className="text-lg font-bold">{event.name}</h2>
                  <p className="text-sm text-muted-foreground">
                    {event.eligibility} · email {event.notify_email ? 'on' : 'off'}
                  </p>
                </div>
                <a
                  className="inline-flex items-center gap-2 rounded border px-3 py-2 text-sm"
                  href={`/api/admin/spin/events/${id}/export`}
                >
                  <Download className="size-4" />
                  Export winners
                </a>
              </div>

              <div className="mt-5 grid gap-3 sm:grid-cols-4">
                <Metric label="Spins" value={monitor.spins_count} />
                <Metric label="Winners / target" value={`${monitor.winners_count} / ${monitor.winners_target}`} />
                <Metric label="Awarded / cap" value={`${formatNaira(monitor.awarded_naira)} / ${formatNaira(monitor.cap_naira)}`} />
                <Metric label="Worst case" value={formatNaira(monitor.worst_case_payout)} />
              </div>

              <div className="mt-4 h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary"
                  style={{ width: `${Math.min(100, monitor.cap_naira ? (monitor.awarded_naira / monitor.cap_naira) * 100 : 0)}%` }}
                />
              </div>

              <div className="mt-5 flex flex-wrap gap-2">
                <Button onClick={() => void act('activate')}>
                  <Play />
                  Activate
                </Button>
                <Button variant="outline" onClick={() => void act('pause')}>
                  <Pause />
                  Pause
                </Button>
                <Button variant="outline" onClick={() => void act('end')}>
                  <Square />
                  End
                </Button>
                <Button variant="outline" onClick={() => setShowFraud((value) => !value)}>
                  <ShieldAlert />
                  Fraud view
                </Button>
              </div>

              {showFraud && (
                <div className="mt-4 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                  <AlertTriangle className="mr-2 inline size-4" />
                  Not connected yet: device data is not available.
                </div>
              )}

              <h3 className="mt-6 font-semibold">Winners</h3>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr>
                      <th className="py-2">Nickname</th>
                      <th>Amount</th>
                      <th>Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.data.winners?.map((winner: any) => (
                      <tr className="border-t" key={winner.id}>
                        <td className="py-2">{winner.nickname}</td>
                        <td>{formatNaira(winner.amount_naira)}</td>
                        <td>{winner.created_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-5 text-sm text-muted-foreground">18+ only. Free entry. Review promotion terms before activation.</p>
            </section>
          )}
        </>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Create event</DialogTitle>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm sm:col-span-2">
              <span className="font-medium">Name</span>
              <input
                className={fieldClass}
                maxLength={120}
                value={form.name}
                onChange={(changeEvent) => update('name', changeEvent.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Starts at (WAT)</span>
              <input
                className={fieldClass}
                type="datetime-local"
                value={form.starts_at}
                onChange={(changeEvent) => update('starts_at', changeEvent.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Ends at (WAT, optional)</span>
              <input
                className={fieldClass}
                type="datetime-local"
                value={form.ends_at}
                onChange={(changeEvent) => update('ends_at', changeEvent.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Spins per user (1–5)</span>
              <input
                className={fieldClass}
                type="number"
                min={1}
                max={5}
                step={1}
                value={form.spins_per_user}
                onChange={(changeEvent) => update('spins_per_user', changeEvent.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Eligibility</span>
              <select
                className={fieldClass}
                value={form.eligibility}
                onChange={(changeEvent) => update('eligibility', changeEvent.target.value as SpinEventFormValues['eligibility'])}
              >
                <option value="all">All users</option>
                <option value="qualified">Qualified users</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Winners target (3 or more)</span>
              <input
                className={fieldClass}
                type="number"
                min={3}
                step={1}
                value={form.winners_target}
                onChange={(changeEvent) => update('winners_target', changeEvent.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Win chance (0.001–1)</span>
              <input
                className={fieldClass}
                type="number"
                min={0.001}
                max={1}
                step={0.001}
                value={form.win_chance}
                onChange={(changeEvent) => update('win_chance', changeEvent.target.value)}
              />
            </label>

            {form.fixed_prizes.map((prize, index) => (
              <label className="flex flex-col gap-1 text-sm" key={index}>
                <span className="font-medium">Fixed prize {index + 1} (₦)</span>
                <input
                  className={fieldClass}
                  type="number"
                  min={1}
                  step="0.01"
                  value={prize}
                  onChange={(changeEvent) => updatePrize(index, changeEvent.target.value)}
                />
              </label>
            ))}

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Random min (multiple of 10)</span>
              <input
                className={fieldClass}
                type="number"
                min={10}
                step={10}
                value={form.random_min}
                onChange={(changeEvent) => update('random_min', changeEvent.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Random max (multiple of 10)</span>
              <input
                className={fieldClass}
                type="number"
                min={10}
                step={10}
                value={form.random_max}
                onChange={(changeEvent) => update('random_max', changeEvent.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Cap (₦)</span>
              <input
                className={fieldClass}
                type="number"
                min={1}
                step="0.01"
                value={form.cap_naira}
                onChange={(changeEvent) => update('cap_naira', changeEvent.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                className="size-4"
                type="checkbox"
                checked={form.notify_email}
                onChange={(changeEvent) => update('notify_email', changeEvent.target.checked)}
              />
              <span className="font-medium">Email winners</span>
            </label>
          </div>

          {formErrors.length > 0 && (
            <ul role="alert" className="space-y-1 rounded-lg border border-destructive/40 p-3 text-sm text-destructive">
              {formErrors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreate(false)}>
              Cancel
            </Button>
            <Button disabled={saving} onClick={() => void create()}>
              {saving ? 'Creating…' : 'Create event'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: any }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-2 text-xl font-bold">{value}</p>
    </div>
  )
}
