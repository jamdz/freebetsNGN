import type { ReactNode } from 'react'

export function TronCard({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="flex flex-col rounded-xl border border-border bg-card p-5">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h2 className="font-display text-lg font-bold text-card-foreground">{title}</h2>
        {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{subtitle}</p>}
      </div>
      {action}
    </div>
    <div className="mt-4 flex flex-1 flex-col">{children}</div>
  </section>
}

export function TronPill({ tone = 'muted', children }: { tone?: 'muted' | 'primary' | 'danger' | 'warning'; children: ReactNode }) {
  const toneClass = tone === 'primary'
    ? 'border-primary/40 bg-primary/10 text-primary'
    : tone === 'danger'
      ? 'border-destructive/40 bg-destructive/10 text-destructive'
      : tone === 'warning'
        ? 'border-border bg-muted text-foreground'
        : 'border-border bg-muted text-muted-foreground'
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${toneClass}`}>{children}</span>
}

export function TronAlert({ tone = 'danger', children }: { tone?: 'danger' | 'warning' | 'info'; children: ReactNode }) {
  const toneClass = tone === 'danger'
    ? 'border-destructive/40 bg-destructive/10 text-destructive'
    : tone === 'warning'
      ? 'border-primary/40 bg-primary/10 text-foreground'
      : 'border-border bg-muted text-muted-foreground'
  return <p role={tone === 'danger' ? 'alert' : 'status'} className={`rounded-lg border p-3 text-sm leading-relaxed ${toneClass}`}>{children}</p>
}

export const inputClass = 'mt-1 h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40'
export const labelClass = 'flex flex-col text-sm font-medium text-foreground'
