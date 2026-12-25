import { buildCsp } from './lib/csp.mjs'

const contentSecurityPolicy = buildCsp('strict')

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [
      { source: '/((?!ad-frame).*)', headers: securityHeaders },
      { source: '/earn', headers: [{ key: 'Content-Security-Policy', value: buildCsp('ad-page') }] },
    ]
  },
  images: { formats: ['image/avif', 'image/webp'] },
}

export default nextConfig
