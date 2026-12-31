import { buildCsp } from './lib/csp.mjs'

const contentSecurityPolicy = buildCsp('strict')
const adminContentSecurityPolicy = buildCsp('admin')

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
]

const adminHeaders = [
  { key: 'Content-Security-Policy', value: adminContentSecurityPolicy },
  ...securityHeaders.slice(1),
]

// The admin console is served under ADMIN_PATH and rewritten to /console-internal by proxy.ts
// (which matches the path case-insensitively). Every admin path gets the baseline headers with a
// CSP that allows no analytics, ad or custom script hosts. Rules are appended after the default
// rule so a matching admin path overrides its CSP, the same way /earn does.
const adminSegments = (process.env.ADMIN_PATH ?? '').trim().replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
const adminPrefix = adminSegments.length > 0 && adminSegments.every((segment) => /^[A-Za-z0-9._-]+$/.test(segment))
  ? `/${adminSegments.join('/')}`
  : null
const adminPrefixes = adminPrefix ? [...new Set([adminPrefix, adminPrefix.toLowerCase()])] : []

const adminHeaderRules = adminPrefixes.flatMap((prefix) => [
  { source: prefix, headers: adminHeaders },
  { source: `${prefix}/:path*`, headers: adminHeaders },
])

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [
      { source: '/((?!ad-frame).*)', headers: securityHeaders },
      ...adminHeaderRules,
      { source: '/earn', headers: [{ key: 'Content-Security-Policy', value: buildCsp('ad-page') }] },
    ]
  },
  images: { formats: ['image/avif', 'image/webp'] },
}

export default nextConfig
