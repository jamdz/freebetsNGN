'use client'

import { Bell, Coins, Gift, Home, ListChecks, Medal, MoreHorizontal, RotateCw, UserRound, WalletCards } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'
import useSWR from 'swr'
import { Button } from '@/components/ui/button'
import { formatNaira } from '@/lib/format'
import { NAV_ITEMS } from '@/lib/config'
import { BrandMark, useSiteBrand } from '@/components/site-brand'
import { useAuth } from '@/components/auth-provider'
import { AdManager } from '@/components/ads/AdManager'

const navIcons = { Home, Fixtures: ListChecks, Leaderboard: Medal, Rewards: Gift, Profile: UserRound }
const navRoutes = { Home: '/home', Fixtures: '/fixtures', Leaderboard: '/leaderboard', Rewards: '/rewards', Profile: '/profile' }
const mobileNavItems = NAV_ITEMS.map((item) => ({ label: item, href: navRoutes[item], icon: navIcons[item] }))
const mobileMoreItems = [
  { label: 'Spin', href: '/spin', icon: RotateCw },
  { label: 'Earn', href: '/earn', icon: Coins },
]

type WalletBalance = { available: number }

async function fetchWalletBalance(url: string): Promise<WalletBalance> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Unable to load wallet balance')
  return response.json()
}

export function AppShell({ children, adsEnabled = true }: { children: React.ReactNode; adsEnabled?: boolean }) {
  const pathname = usePathname()
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false)
  const { user } = useAuth()
  const { siteName } = useSiteBrand()
  const { data: wallet } = useSWR(user ? '/api/wallet/balance' : null, fetchWalletBalance)
  const walletBalance = typeof wallet?.available === 'number' ? wallet.available : user?.rewardBalanceNaira
  const initials = (user?.nickname || 'Player').slice(0, 2).toUpperCase()

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/95 backdrop-blur">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center gap-3 px-4">
          <Link href="/home" className="flex shrink-0 items-center gap-2" aria-label={siteName}>
            <BrandMark size="md" showName nameClassName="hidden sm:inline" />
          </Link>

          <nav aria-label="Primary navigation" className="hidden min-w-0 flex-1 items-center gap-0 md:flex">
            {NAV_ITEMS.map((item) => {
              const Icon = navIcons[item]
              const href = navRoutes[item]
              const isActive = item === 'Profile' ? pathname === '/profile' : pathname === href || (item === 'Home' && pathname === '/')
              return (
                <Link key={item} href={href} aria-current={isActive ? 'page' : undefined} className={`flex items-center gap-2 rounded-lg px-2 py-2 text-sm font-semibold transition-colors ${isActive ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
                  <Icon className="size-4" />
                  <span className="hidden xl:inline">{item}</span>
                </Link>
              )
            })}
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Link
              href="/rewards"
              aria-label={walletBalance === undefined ? 'Wallet balance unavailable. Open rewards' : `Wallet balance ${formatNaira(walletBalance)}. Open rewards`}
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-amber-300/20 bg-amber-300/8 px-2.5 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-300/15 sm:gap-2 sm:px-3 sm:text-sm"
            >
              <WalletCards className="size-4 shrink-0 text-amber-300" />
              <span className="tabular-nums">{walletBalance === undefined ? '—' : formatNaira(walletBalance)}</span>
            </Link>
            <Button aria-label="Notifications" variant="ghost" size="icon"><Bell /></Button>
            <Link href="/spin" aria-label="Open spin the wheel" className="hidden text-sm font-semibold text-primary hover:text-foreground sm:inline">Spin</Link><Link href="/earn" aria-label="Open earn page" className="hidden text-sm font-semibold text-muted-foreground hover:text-foreground sm:inline">Earn</Link><Link href="/profile" aria-label="Open profile" className="flex size-9 items-center justify-center rounded-full border border-primary/40 bg-primary/15 font-display text-xs font-bold text-primary">{initials}</Link>
          </div>
        </div>
      </header>

      {adsEnabled ? <AdManager>{children}</AdManager> : children}

      <footer className="mx-auto flex max-w-6xl flex-col gap-2 border-t border-border/60 px-4 py-6 pb-24 text-xs text-muted-foreground md:pb-6"><div className="flex flex-wrap gap-x-4 gap-y-2"><Link href="/terms" className="hover:text-foreground">Terms</Link><Link href="/privacy" className="hover:text-foreground">Privacy</Link><Link href="/prize-rules" className="hover:text-foreground">Prize rules</Link><Link href="/responsible-play" className="hover:text-foreground">Responsible play</Link></div><p>{siteName}. 18+ only. No stakes involved. Not affiliated with any league, club or broadcaster.</p></footer><nav aria-label="Mobile primary navigation" className="fixed inset-x-0 bottom-0 z-40 border-t border-border/70 bg-card/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        <div id="mobile-more-menu" className={mobileMoreOpen ? 'mx-auto mt-2 grid max-w-md grid-cols-2 gap-2 rounded-2xl border border-border/70 bg-card p-2 shadow-lg' : 'hidden'}>
          {mobileMoreItems.map((item) => {
            const Icon = item.icon
            const isActive = pathname === item.href
            return <Link key={item.label} href={item.href} onClick={() => setMobileMoreOpen(false)} aria-current={isActive ? 'page' : undefined} className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-colors ${isActive ? 'border-primary/40 bg-primary/12 text-primary' : 'border-border bg-background text-muted-foreground hover:text-foreground'}`}><Icon className="size-5" /><span>{item.label}</span></Link>
          })}
        </div>
        <div className="mx-auto grid max-w-md grid-cols-6 items-start gap-0.5 px-1 py-2">
          {mobileNavItems.map((item) => {
            const Icon = item.icon
            const isActive = pathname === item.href || (item.label === 'Home' && pathname === '/')
            return <Link key={item.label} href={item.href} aria-current={isActive ? 'page' : undefined} className={`flex min-w-0 flex-col items-center gap-1 rounded-xl px-1 py-1.5 text-[10px] leading-none transition-colors ${isActive ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-primary'}`}><Icon className="size-5 shrink-0" /><span className="w-full truncate text-center">{item.label}</span></Link>
          })}
          <button type="button" aria-expanded={mobileMoreOpen} aria-controls="mobile-more-menu" onClick={() => setMobileMoreOpen((open) => !open)} className={`flex min-w-0 flex-col items-center gap-1 rounded-xl px-1 py-1.5 text-[10px] leading-none transition-colors ${mobileMoreItems.some((item) => pathname === item.href) ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-primary'}`}><MoreHorizontal className="size-5 shrink-0" /><span>More</span></button>
        </div>
      </nav>
    </div>
  )
}
