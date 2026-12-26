import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { chromium } from 'playwright-core'
import type { OutgoingHttpHeaders } from 'node:http'
import type { NetworkRequestOptions, NetworkResponse } from './contracts.ts'

export function publicAddress(address: string): boolean {
  return ipaddr.process(address).range() === 'unicast'
}

export async function request(
  url: string,
  { cookie, body, type, signal }: NetworkRequestOptions = {},
): Promise<NetworkResponse> {
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol) || u.username || u.password)
    throw Error('blocked')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const ips = await lookup(host, { all: true })
  if (!ips.length || !ips.every((ip) => publicAddress(ip.address)))
    throw Error('blocked')
  const { address, family } = ips[0]
  return new Promise((resolve, reject) => {
    const headers: OutgoingHttpHeaders = {
      'user-agent': 'BinaryEngine/1.0',
      'accept-encoding': 'identity',
    }
    if (cookie) headers.cookie = cookie
    if (body)
      headers['content-type'] = type || 'application/x-www-form-urlencoded'
    const client = u.protocol === 'https:' ? https : http
    const options = {
      agent: false,
      signal,
      headers,
      method: body ? 'POST' : 'GET',
      autoSelectFamily: false,
      lookup: (_, opts, cb) => cb(null, address, family),
    }
    const req = client.request(u, options, async (res) => {
      try {
        const chunks = []
        let size = 0
        for await (const chunk of res) {
          if ((size += chunk.length) > 5_000_000) throw Error('unsupported')
          chunks.push(chunk)
        }
        const responseHeaders: Record<string, string | undefined> = {}
        for (const [name, value] of Object.entries(res.headers)) {
          if (typeof value === 'string') responseHeaders[name] = value
          else if (Array.isArray(value))
            responseHeaders[name] = value.join(', ')
        }
        resolve({
          status: res.statusCode ?? 0,
          headers: responseHeaders,
          text: Buffer.concat(chunks).toString(),
        })
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
    req.end(body)
  })
}

export async function render(
  url: string,
  html: string,
  load: (url: string) => Promise<NetworkResponse>,
  signal: AbortSignal,
): Promise<string> {
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'msedge',
    chromiumSandbox: true,
    timeout: 5000,
    args: [
      '--disable-background-networking',
      '--disable-quic',
      '--proxy-server=http://127.0.0.1:1',
      '--proxy-bypass-list=<-loopback>',
    ],
  })
  const close = () => browser.close().catch(() => {})
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    const page = await browser.newPage({
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    await page.routeWebSocket('**/*', (ws) => ws.close())
    let remaining = 24
    await page.route('**/*', async (route) => {
      const r = route.request()
      try {
        if (
          --remaining < 0 ||
          r.method() !== 'GET' ||
          new URL(r.url()).origin !== new URL(url).origin
        )
          return await route.abort()
        if (r.isNavigationRequest()) {
          if (
            r.frame() !== page.mainFrame() ||
            r.url() !== new URL(url).href.split('#')[0]
          )
            return await route.abort()
          return await route.fulfill({ contentType: 'text/html', body: html })
        }
        if (!['fetch', 'xhr', 'script'].includes(r.resourceType()))
          return await route.abort()
        const result = await load(r.url())
        await route.fulfill({
          body: result.text,
          status: result.status,
          contentType: result.headers['content-type'] || 'text/plain',
        })
      } catch {
        await route.abort().catch(() => {})
      }
    })
    await page.goto(url, { timeout: 5000, waitUntil: 'domcontentloaded' })
    const pending =
      '#replies:empty,#comments:empty,.replies:empty,#root:empty,#app:empty,[aria-busy=true],[data-loading=true]'
    if (await page.locator(pending).count()) {
      await page
        .waitForFunction(
          (selector) =>
            [...document.querySelectorAll(selector)].every((el) =>
              el.shadowRoot?.textContent.trim(),
            ),
          pending,
          { timeout: 3500 },
        )
        .catch(() => {})
    }
    await page
      .waitForLoadState('networkidle', { timeout: 2500 })
      .catch(() => {})
    // page.content() alone drops open shadow trees. Copy their rendered
    // children into an inert snapshot, leaving the running page unchanged.
    return await page.evaluate(() => {
      const sourceRoot = document.documentElement
      const snapshot = sourceRoot.cloneNode(true) as HTMLElement
      const pending: Array<[Node, Node]> = [[sourceRoot, snapshot]]
      while (pending.length) {
        const [source, copy] = pending.pop()!
        const originalChildren = Array.from(source.childNodes)
        const copiedChildren = Array.from(copy.childNodes)
        originalChildren.forEach((child, index) => {
          pending.push([child, copiedChildren[index]])
        })
        if (source instanceof Element && source.shadowRoot) {
          const fragment = document.createDocumentFragment()
          for (const child of source.shadowRoot.childNodes) {
            const clone = child.cloneNode(true)
            fragment.append(clone)
            pending.push([child, clone])
          }
          copy.appendChild(fragment)
        }
      }
      return snapshot.outerHTML
    })
  } finally {
    signal.removeEventListener('abort', close)
    await close()
  }
}
