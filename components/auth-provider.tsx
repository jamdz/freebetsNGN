'use client'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { mutate as mutateSwrCache } from 'swr'
import { createClient } from '@/lib/supabase/client'
import { lagosDate } from '@/lib/dates'

type Credentials = {
  id?: string
  email?: string
  nickname?: string
  phone?: string
  password?: string
  rewardBalanceNaira?: number
  referralCode?: string
  campaignCode?: string
  emailVerified?: boolean
  phoneVerified?: boolean
  status?: string
  streakCount?: number
  streakDays?: number
  boostersBonus?: number
  boostersPerWeek?: number
  bonusPerStreak?: number
  lastVisitDate?: string
}
type AuthContextValue = { user: Credentials | null; ready: boolean; signUp: (data: Credentials) => Promise<void>; signIn: (data: Credentials) => Promise<boolean>; signOut: () => Promise<void>; verifyOtp: (otp: string) => Promise<boolean> }
const AuthContext = createContext<AuthContextValue | null>(null)
const publicRoutes = ['/', '/login', '/signup', '/verify', '/forgot-password', '/reset-password', '/ad-verification', '/terms', '/privacy', '/prize-rules', '/responsible-play']

function isAdminPathname(pathname: string) {
  const normalized = pathname.toLowerCase()
  return normalized === '/console-internal' || normalized.startsWith('/console-internal/') || normalized.split('/').includes('admin')
}

async function loadStatus(accessToken?: string): Promise<Credentials | null> {
  const response = await fetch('/api/auth/status', { cache: 'no-store', headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined })
  if (!response.ok) return null
  const { user } = await response.json()
  return {
    ...user,
    emailVerified: user.email_verified,
    phoneVerified: user.phone_verified,
    streakCount: user.streak_count,
    streakDays: typeof user.streak_days === 'number' ? user.streak_days : undefined,
    boostersBonus: typeof user.boosters_bonus === 'number' ? user.boosters_bonus : undefined,
    boostersPerWeek: typeof user.boosters_per_week === 'number' ? user.boosters_per_week : undefined,
    bonusPerStreak: typeof user.bonus_per_streak === 'number' ? user.bonus_per_streak : undefined,
    lastVisitDate: user.last_visit_date ?? undefined,
    rewardBalanceNaira: typeof user.reward_balance_naira === 'number' ? user.reward_balance_naira : undefined,
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<Credentials | null>(null)
  const [ready, setReady] = useState(false)
  const router = useRouter()
  const pathname = usePathname()
  const isAdminRoute = isAdminPathname(pathname)
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null)
  const getSupabase = () => { if (!supabaseRef.current) supabaseRef.current = createClient(); return supabaseRef.current }
  const refreshUser = async (accessToken?: string) => { const next = await loadStatus(accessToken); setUser(next); return next }
  const recordVisit = async (userId?: string) => {
    const key = `freebet-visit-${userId ?? 'current'}-${lagosDate(new Date())}`
    if (sessionStorage.getItem(key)) return
    try {
      const response = await fetch('/api/visit', { method: 'POST' })
      if (!response.ok) return
      sessionStorage.setItem(key, '1')
      await refreshUser()
    } catch {
      // The next visit will retry recording today's activity.
    }
  }
  useEffect(() => {
    if (isAdminRoute) { setUser(null); setReady(false); return }
    setReady(false)
    let mounted = true
    const supabase = getSupabase()
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return
      if (data.session) {
        await refreshUser()
        if (mounted) await recordVisit(data.session.user.id)
      }
      if (mounted) setReady(true)
    })
    const { data: subscription } = supabase.auth.onAuthStateChange(async (event, session) => { if (!mounted || event === 'INITIAL_SESSION') return; if (session) await refreshUser(); else setUser(null); setReady(true) })
    return () => { mounted = false; subscription.subscription.unsubscribe() }
  }, [isAdminRoute])
  useEffect(() => { if (!ready || isAdminRoute) return; const isPublic = publicRoutes.some((route) => pathname === route || pathname.startsWith(`${route}/`)); if (!user && !isPublic) router.replace('/login'); if (user && ['/login','/signup'].includes(pathname)) router.replace('/home') }, [pathname, isAdminRoute, ready, user, router])
  const signUp = async (data: Credentials) => {
    const { error } = await getSupabase().auth.signUp({ email: data.email!, password: data.password!, options: { emailRedirectTo: process.env.NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL ?? `${window.location.origin}/auth/callback`, data: { nickname: data.nickname, phone: data.phone, referralCode: data.referralCode?.trim().toUpperCase() || null, campaignCode: data.campaignCode?.trim().toUpperCase() || null } } })
    if (error) throw new Error(error.message.includes('rate') ? 'Too many attempts. Please try again later.' : 'Unable to create account. Check your details and try again.')
    router.push(`/verify?email=${encodeURIComponent(data.email!)}`)
  }
  const signIn = async (data: Credentials) => {
    const resolve = await fetch('/api/auth/resolve-identifier', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: data.nickname }) })
    if (!resolve.ok) return false
    const details = await resolve.json()
    if (details.status === 'banned' || details.status === 'suspended') return false
    const { error } = await getSupabase().auth.signInWithPassword({ email: details.email, password: data.password! })
    if (error) return false
    const { data: { session } } = await getSupabase().auth.getSession()
    const next = await refreshUser(session?.access_token)
    if (!next) { await getSupabase().auth.signOut(); return false }
    void recordVisit(session?.user.id)
    router.push('/home')
    return true
  }
  const signOut = async () => { await getSupabase().auth.signOut(); await mutateSwrCache(() => true, undefined, { revalidate: false }); setUser(null); router.replace('/login') }
  const verifyOtp = async (otp: string) => {
    const response = await fetch('/api/auth/verify-phone', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: otp }) })
    if (!response.ok) return false
    await refreshUser()
    router.push('/home')
    return true
  }
  const value = useMemo(() => ({ user, ready, signUp, signIn, signOut, verifyOtp }), [user, ready])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
export function useAuth() { const context = useContext(AuthContext); if (!context) throw new Error('useAuth must be used within AuthProvider'); return context }
