const BASE_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox'

function frameOrigin(src: string) {
  try {
    return new URL(src, window.location.origin).origin
  } catch {
    return window.location.origin
  }
}

export function adFrameSandbox(src: string) {
  const origin = frameOrigin(src)
  return origin !== window.location.origin ? `${BASE_SANDBOX} allow-same-origin` : BASE_SANDBOX
}

export function isAdFrameMessageOrigin(src: string, messageOrigin: string) {
  const origin = frameOrigin(src)
  if (messageOrigin === origin) return true
  // Same-origin frames are sandboxed without same-origin access, so their messages carry an opaque origin.
  return origin === window.location.origin && messageOrigin === 'null'
}
