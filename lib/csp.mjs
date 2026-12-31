const supabaseOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin
  } catch {
    return "'self'"
  }
})()
const supabaseSocketOrigin = supabaseOrigin.replace(/^https:/, 'wss:')

// When enabling or changing creatives in ad_networks / offerwall settings, add each provider origin
// to the relevant directive below. Static config cannot read database rows at request time.
const adHosts = [
  'https://czernik.org',
  'https://*.a-ads.com',
  'https://*.adsterra.com',
  'https://*.adgem.com',
]
const analyticsHosts = ['https://www.googletagmanager.com', 'https://www.google-analytics.com']
const customAdScriptHosts = (process.env.AD_SCRIPT_HOSTS ?? '').split(',').map((host) => host.trim()).filter(Boolean).flatMap((value) => {
  const host = value.replace(/^https:\/\//i, '').replace(/\/+$/, '')
  return /^(?:\*\.)?[a-z0-9.-]+(?::\d+)?$/i.test(host) ? [`https://${host}`] : []
})
const adScriptHosts = [...new Set([...customAdScriptHosts, 'https://quge5.com', 'https://boroka.org', 'https://b3mny.com', 'https://auqot.com', 'https://ekhay.com'])]
const adImageHosts = ['https://static.nresystems.com']
const adConnectHosts = ['https://6opo.com', 'https://usrpubtrck.com']

function adFrameOrigin() {
  try {
    const url = new URL(process.env.AD_FRAME_ORIGIN ?? '')
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : null
  } catch { return null }
}

// allowAdSources=false is the admin console policy: no analytics hosts, ad hosts or custom ad
// script hosts can load scripts or be contacted. Images and frames stay the same as strict.
function strictDirectives({ allowAdSources = true } = {}) {
  const developmentScriptSources = process.env.NODE_ENV === 'development' ? ["'unsafe-eval'"] : []
  const adFrame = adFrameOrigin()
  const frameSources = [...new Set(["'self'", ...adHosts, ...(adFrame ? [adFrame] : [])])]
  const scriptSources = ["'self'", "'unsafe-inline'", ...developmentScriptSources, ...(allowAdSources ? [...analyticsHosts, ...adHosts, ...adScriptHosts] : [])]
  const connectSources = ["'self'", supabaseOrigin, supabaseSocketOrigin, ...(allowAdSources ? [...analyticsHosts, ...adHosts, ...adConnectHosts] : [])]
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    `script-src ${scriptSources.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${supabaseOrigin} ${adHosts.join(' ')} ${adImageHosts.join(' ')}`,
    "font-src 'self' data:",
    `connect-src ${connectSources.join(' ')}`,
    `frame-src ${frameSources.join(' ')}`,
    'report-uri /api/csp-report',
    'upgrade-insecure-requests',
  ]
}

export function buildCsp(mode) {
  if (mode === 'strict') return strictDirectives().join('; ')
  if (mode === 'admin') return strictDirectives({ allowAdSources: false }).join('; ')
  if (mode !== 'ad-page') throw new Error(`Unsupported CSP mode: ${mode}`)

  return strictDirectives().flatMap((directive) => {
    if (directive.startsWith('connect-src ') || directive.startsWith('img-src ')) return [`${directive} https:`]
    if (directive.startsWith('frame-src ')) return [directive, "media-src 'self' https:", "worker-src 'self' blob:"]
    return [directive]
  }).join('; ')
}
