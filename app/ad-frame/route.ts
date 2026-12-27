import { adPageFromPath, type AdPage, type AdSize } from '@/lib/ad-settings'
import { readAdSettings, AD_PAGES } from '@/lib/server/ads'
import { aadsUnitSnippet, isAadsUnitId, parseAdSnippet } from '@/lib/server/ad-snippets'
import { hasAdminSession } from '@/lib/admin-auth'
import { verifyAdFrameToken } from '@/lib/server/ad-frame-token'

export const dynamic = 'force-dynamic'

const dimensions: Record<AdSize, { width: number; height: number }> = {
  '320x100': { width: 320, height: 100 },
  '300x250': { width: 300, height: 250 },
  '728x90': { width: 728, height: 90 },
  native: { width: 0, height: 0 },
}
const securityHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "default-src 'none'; script-src https: 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline' https:; img-src https: data:; font-src https: data:; frame-src https:; connect-src https:; media-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; report-uri /api/csp-report",
}
const adFrameHost = (() => {
  try {
    const url = new URL(process.env.AD_FRAME_ORIGIN ?? '')
    return url.protocol === 'https:' && !url.username && !url.password ? url.host.toLowerCase() : null
  } catch { return null }
})()
const siteOrigin = (() => {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '')
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch { return null }
})()
const adFrameHostHeaders: Record<string, string> = (() => {
  if (!adFrameHost) return securityHeaders
  const headers: Record<string, string> = { ...securityHeaders }
  delete headers['X-Frame-Options']
  headers['Content-Security-Policy'] = securityHeaders['Content-Security-Policy'].replace("frame-ancestors 'self'", `frame-ancestors ${siteOrigin ?? "'self'"}`)
  return headers
})()
const isAdFrameHost = (request: Request) => {
  if (!adFrameHost) return false
  const headerHost = request.headers.get('host')?.toLowerCase()
  if (headerHost) return headerHost === adFrameHost
  try { return new URL(request.url).host.toLowerCase() === adFrameHost } catch { return false }
}
const htmlEntities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => htmlEntities[character])
const emptyResponse = (headers: Record<string, string>, debug: boolean, message = 'No active creative is available for this placement.') => debug
  ? new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:12px;background:#111;color:#fff;font:13px system-ui"><strong>Ad slot check</strong><p>${escapeHtml(message)}</p><script>parent.postMessage({type:'freebet-ad-diagnostic',stage:'server-creative-unavailable',detail:{reason:${JSON.stringify(message).replaceAll('<', '\\u003c')}}},'*')</script></body></html>`, { status: 200, headers: { ...securityHeaders, 'Cache-Control': 'private, no-store' } })
  : new Response(null, { status: 204, headers })

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const pageParam = params.get('page')
  const slotParam = params.get('slot')
  const onAdFrameHost = isAdFrameHost(request)
  const responseHeaders = onAdFrameHost ? adFrameHostHeaders : securityHeaders
  const empty = (debug: boolean, message?: string) => emptyResponse(responseHeaders, debug, message)
  const hasAdConsent = /(?:^|;\s*)freebet_ads_consent=accepted(?:;|$)/.test(request.headers.get('cookie') ?? '')
  const debug = params.get('debug') === '1' && hasAdConsent && await hasAdminSession() && !onAdFrameHost
  const debugNetwork = debug && params.get('debugNetwork') === 'Adsterra'
  const formatParam = params.get('format')
  if (onAdFrameHost) {
    if (!pageParam || !AD_PAGES.includes(pageParam as AdPage) || !slotParam || !/^\d+$/.test(slotParam)) return empty(false, 'The page or slot identifier is invalid.')
    if (!verifyAdFrameToken(params.get('t') ?? '', pageParam, slotParam)) return empty(false, 'This ad frame request is not authorized.')
  } else {
    if (!hasAdConsent) return empty(false)
    if (!pageParam || !AD_PAGES.includes(pageParam as AdPage) || !slotParam || !/^\d+$/.test(slotParam)) return empty(debug, 'The page or slot identifier is invalid.')

    const referer = request.headers.get('referer')
    if (referer && !debug) {
      try {
        const refererPage = adPageFromPath(new URL(referer).pathname)
        if (!refererPage || refererPage !== pageParam) return empty(false)
      } catch {
        return empty(false)
      }
    }
  }

  try {
    const settings = await readAdSettings()
    const page = pageParam as AdPage
    const placement = settings.placements[page]
    const index = Number(slotParam)
    const slot = placement?.slots[index]
    const validFormats: AdSize[] = ['320x100', '300x250', '728x90', 'native']
    if (debugNetwork && !validFormats.includes(formatParam as AdSize)) return empty(true, 'The selected Adsterra format is invalid.')
    if (!debugNetwork && !placement?.enabled) return empty(debug, 'The page placement is disabled.')
    if (!debugNetwork && (!slot || !dimensions[slot.size])) return empty(debug, 'No slot is configured at this index.')

    const network = debugNetwork ? 'Adsterra' : slot!.network
    const size = debugNetwork ? formatParam as AdSize : slot!.size
    let source = ''
    if (network === 'A-ADS') {
      const config = settings.networks.aads
      const stored = config.active && config.unitActive[size] ? config.units[size] : ''
      if (isAadsUnitId(stored)) source = aadsUnitSnippet(stored, dimensions[size])
      else source = stored
    } else {
      const config = settings.networks.adsterra
      if (!config.active) return empty(debug, 'Adsterra network is disabled.')
      const formatActive = size === 'native' ? config.nativeActive : config.bannerActive[size]
      if (!formatActive) return empty(debug, `Adsterra ${size} format is disabled.`)
      source = size === 'native' ? config.native : config.banner[size]
    }
    if (!source) return empty(debug, `No saved ${network} ${size} creative.`)

    const parsed = parseAdSnippet(source)
    if (!parsed.ok) return empty(debug, `Saved creative failed validation: ${parsed.issues.join(' ')}`)
    const isNative = size === 'native'
    let creativeHost = 'none detected'
    const creativeSource = parsed.html.match(/\bsrc="(https:\/\/[^\"]+)"/i)?.[1]
    if (creativeSource) { try { creativeHost = new URL(creativeSource).hostname } catch {} }
    const pageScript = `<script>const page=${JSON.stringify(page)},slot=${JSON.stringify(slotParam)};${isNative ? "const sendHeight=()=>parent.postMessage({type:'freebet-ad-height',page,slot,size:'native',height:document.documentElement.scrollHeight},'*');new ResizeObserver(sendHeight).observe(document.documentElement);" : ''}${debug ? `const diagnostic=(stage,detail={})=>parent.postMessage({type:'freebet-ad-diagnostic',page,slot,stage,detail},'*');diagnostic('document-start',{origin:location.origin,opaqueOrigin:location.origin==='null'});diagnostic('server-creative-returned',{network:${JSON.stringify(network)},format:${JSON.stringify(size)},sourceHost:${JSON.stringify(creativeHost)},httpStatus:200});const seenScripts=new WeakSet(),seenFrames=new WeakSet(),seenImages=new WeakSet();const resourceHost=value=>{try{return new URL(value,location.href).hostname}catch{return 'unknown'}};const documentCategory=()=>location.href==='about:blank'?'about:blank':location.protocol==='about:'?'about:other':'ad-frame';const resourceTypeFor=node=>node.matches('img[src]')?'image':node.matches('script[src]')?'script':node.matches('iframe')?'frame':'other';` : ''}${debug ? "const inspect=node=>{if(!(node instanceof Element))return;if(node.matches('script[src]')&&!seenScripts.has(node)){seenScripts.add(node);const host=resourceHost(node.src);diagnostic('script-requested',{host,resourceType:'script',documentCategory:documentCategory()});node.addEventListener('load',()=>diagnostic('script-loaded',{host,resourceType:'script',documentCategory:documentCategory()}));node.addEventListener('error',()=>diagnostic('script-load-error',{host,resourceType:'script',documentCategory:documentCategory()}));}if(node.matches('iframe')&&!seenFrames.has(node)){seenFrames.add(node);const host=node.src?resourceHost(node.src):'about:blank';diagnostic('nested-frame-created',{host,documentCategory:node.src?'external-frame':'about:blank'});node.addEventListener('load',()=>diagnostic('nested-frame-loaded',{host,documentCategory:node.src?'external-frame':'about:blank'}));node.addEventListener('error',()=>diagnostic('nested-frame-error',{host,documentCategory:node.src?'external-frame':'about:blank'}));}if(node.matches('img[src]')&&!seenImages.has(node)){seenImages.add(node);const host=resourceHost(node.src);diagnostic('image-requested',{host,resourceType:'image',documentCategory:documentCategory()});node.addEventListener('load',()=>diagnostic('image-loaded',{host,resourceType:'image',documentCategory:documentCategory()}));node.addEventListener('error',()=>diagnostic('image-load-error',{host,resourceType:'image',documentCategory:documentCategory()}));}};new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(inspect))).observe(document,{subtree:true,childList:true});document.querySelectorAll('script[src],iframe,img[src]').forEach(inspect);addEventListener('error',event=>{const target=event.target;diagnostic(target&&target.src?'resource-error':'script-error',{host:target&&target.src?resourceHost(target.src):'unknown',resourceType:target instanceof Element?resourceTypeFor(target):'script',documentCategory:documentCategory()})},true);addEventListener('securitypolicyviolation',event=>{diagnostic('csp-violation',{host:resourceHost(event.blockedURI),resourceType:resourceTypeFor({matches:selector=>selector==='img[src]'&&event.effectiveDirective.includes('img-src')||selector==='script[src]'&&event.effectiveDirective.includes('script-src')||selector==='iframe'&&(event.effectiveDirective.includes('frame-src')||event.effectiveDirective.includes('child-src'))}),directive:event.effectiveDirective||event.violatedDirective,violatedDirective:event.violatedDirective,documentCategory:documentCategory(),sourceFileHost:resourceHost(event.sourceFile),disposition:event.disposition,diagnosticContext:'ad-frame-document'})});const reportBox=document.createElement('pre');reportBox.style='position:fixed;bottom:0;left:0;right:0;max-height:35vh;overflow:auto;margin:0;padding:6px;background:#111;color:#fff;font:11px monospace;z-index:2147483647';document.body.append(reportBox);function report(message){const line=document.createElement('div');line.textContent=message;reportBox.append(line)}diagnostic('creative-markup-ready',{scripts:document.querySelectorAll('script[src]').length,iframes:document.querySelectorAll('iframe').length});" : ''}addEventListener('load',()=>{${isNative ? 'sendHeight();' : ''}${debug ? "report('Iframe document loaded; creative markup was validated. This does not confirm script execution, a visible ad, or a paid impression.');diagnostic('document-loaded',{visible:document.visibilityState==='visible'});" : ''}});${debug ? "const observe=()=>{const adElements=[...document.querySelectorAll('iframe,ins,[id*=ad]')];const visible=adElements.some(element=>{const rect=element.getBoundingClientRect(),style=getComputedStyle(element);return rect.width>1&&rect.height>1&&style.display!=='none'&&style.visibility!=='hidden'});diagnostic('visibility-check',{visible,elementCount:adElements.length});};new MutationObserver(observe).observe(document.documentElement,{subtree:true,childList:true,attributes:true});setInterval(observe,3000);" : ''}</script>`
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="background:transparent;margin:0;${isNative ? '' : 'display:flex;align-items:center;justify-content:center;overflow:hidden;'}">${pageScript}${parsed.html}</body></html>`
    return new Response(html, { status: 200, headers: { ...responseHeaders, 'Cache-Control': 'private, no-store' } })
  } catch {
    return empty(debug, 'The ad settings could not be read for this slot.')
  }
}
