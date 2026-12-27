import { createServer } from 'node:http'
import { appendFile, mkdir } from 'node:fs/promises'
import type {
  EngineReply,
  EngineRunner,
  EngineTraceContext,
} from './contracts.ts'

const secretKey =
  /account|cookie|pass(?:word|wd)?|secret|token|authorization|credential|api[_-]?key/i
const urlKey = /(?:url|uri)$/i
const traceTextLimit = 4000

export function isAllowedLocalRequest(
  hostHeader: string | undefined,
  originHeader: string | undefined,
): boolean {
  const host = hostHeader?.toLowerCase()
  const hostname = host?.split(':')[0]
  const localHosts = ['localhost', '127.0.0.1']
  if (!host || !hostname || !localHosts.includes(hostname)) return false
  if (!originHeader) return true
  try {
    const origin = new URL(originHeader)
    return (
      origin.protocol === 'http:' &&
      origin.origin === `http://${host}` &&
      localHosts.includes(origin.hostname)
    )
  } catch {
    return false
  }
}

export function isAllowedProductionRequest(
  hostHeader: string | undefined,
  originHeader: string | undefined,
  allowedOrigins: readonly string[],
  requireOrigin = true,
): boolean {
  if (!hostHeader || !allowedOrigins.length) return false

  let requestHost: string
  try {
    requestHost = new URL(`https://${hostHeader}`).host
  } catch {
    return false
  }

  const matchingOrigin = allowedOrigins
    .map((value) => {
      try {
        const origin = new URL(value)
        return origin.protocol === 'https:' ? origin.origin : ''
      } catch {
        return ''
      }
    })
    .find((origin) => {
      if (!origin) return false
      return new URL(origin).host === requestHost
    })
  if (!matchingOrigin) return false
  if (!originHeader) return !requireOrigin

  try {
    const origin = new URL(originHeader)
    return origin.protocol === 'https:' && origin.origin === matchingOrigin
  } catch {
    return false
  }
}

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<
    string,
    { count: number; resetAt: number }
  >()

  consume(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): { allowed: boolean; retryAfterSeconds: number } {
    const bucket = this.buckets.get(key)
    if (!bucket || now >= bucket.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs })
      return { allowed: true, retryAfterSeconds: 0 }
    }
    if (bucket.count >= limit)
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      }
    bucket.count++
    return { allowed: true, retryAfterSeconds: 0 }
  }
}

function redactText(value: string) {
  return value
    .replace(/\b(cookie|set-cookie)\s*[:=][^\r\n]*/gi, '$1=[REDACTED]')
    .replace(
      /\b(authorization|password|passwd|api[-_ ]?key|access[_ -]?token|refresh[_ -]?token|secret)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => redactUrl(url))
}

function redactUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.username) url.username = '[REDACTED]'
    if (url.password) url.password = '[REDACTED]'
    for (const key of url.searchParams.keys())
      if (secretKey.test(key)) url.searchParams.set(key, '[REDACTED]')
    return url.href
  } catch {
    return value.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[REDACTED]@')
  }
}

function sanitizePath(value: string | undefined) {
  if (!value) return value
  try {
    const url = new URL(value, 'http://localhost')
    for (const key of url.searchParams.keys())
      if (secretKey.test(key)) url.searchParams.set(key, '[REDACTED]')
    return url.pathname + url.search + url.hash
  } catch {
    return redactText(value)
  }
}

function sanitizeTraceValue(value: unknown, key = ''): unknown {
  if (secretKey.test(key)) return '[REDACTED]'
  if (Array.isArray(value)) return value.map((item) => sanitizeTraceValue(item))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        sanitizeTraceValue(childValue, childKey),
      ]),
    )
  if (typeof value === 'string') {
    const clean = redactText(value)
    return urlKey.test(key) ? redactUrl(clean) : clean
  }
  return value
}

let traceWrites = Promise.resolve()

function appendTraceLine(record: Record<string, unknown>) {
  const write = traceWrites.then(async () => {
    await mkdir('.local', { recursive: true })
    await appendFile(
      '.local/trace.jsonl',
      JSON.stringify(sanitizeTraceValue(record)) + '\n',
      'utf8',
    )
  })
  traceWrites = write.catch(() => undefined)
  return write
}

function truncateTraceText(value: string) {
  const text = redactText(value)
  return text.slice(0, traceTextLimit)
}

export function engineServer(run: EngineRunner) {
  return createServer(async (req, res) => {
    const trace: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      path: sanitizePath(req.url),
      requestBody: null,
      branch: 'not run',
      candidateUrls: [],
      finalResults: [],
    }
    const traceContext: EngineTraceContext = { candidateUrls: [] }
    let responseStarted = false
    const send = async (data: EngineReply) => {
      if (responseStarted || res.writableEnded) return
      responseStarted = true
      trace.branch = traceContext.branch ?? trace.branch
      trace.candidateUrls = sanitizeTraceValue(
        traceContext.candidateUrls ?? [],
        'candidateUrls',
      )
      if (data.error) trace.error = sanitizeTraceValue(data.error, 'error')
      if (req.url === '/find')
        trace.finalResults = sanitizeTraceValue(
          (data.results ?? []).map((result) => ({
            url: result.url,
            title: result.title ?? '',
            why: result.why ?? '',
          })),
          'finalResults',
        )
      if (req.url === '/inspect' || req.url === '/open') {
        trace.warnings = sanitizeTraceValue(data.warnings ?? [], 'warnings')
        const returned =
          req.url === '/open'
            ? String(data.content ?? '')
            : JSON.stringify(sanitizeTraceValue(data))
        trace.returnedText = truncateTraceText(returned)
        trace.textTruncated = redactText(returned).length > traceTextLimit
      }
      if (process.env.SEARCH_TRACE === '1') {
        try {
          await appendTraceLine(trace)
        } catch (e) {
          console.error(
            'SEARCH_TRACE could not append .local/trace.jsonl:',
            e instanceof Error ? e.message : String(e),
          )
        }
      }
      if (process.env.SEARCH_METRICS === '1') {
        const endpoint = ['/find', '/inspect', '/open'].includes(req.url)
          ? req.url
          : 'other'
        console.log(
          'metric',
          endpoint,
          data.error?.code ??
            data.results?.length ??
            data.outline?.length ??
            data.content?.length,
          data.warnings?.map((w) => w.code).join(',') || '-',
        )
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(data))
    }
    const fail = async (code: string) => {
      if (!trace.error)
        trace.error = {
          code,
          message: 'Request could not be completed.',
        }
      await send({
        error: { code, message: 'Request could not be completed.' },
      })
    }
    let signal: AbortSignal | undefined
    if (
      req.method !== 'POST' ||
      !isAllowedLocalRequest(req.headers.host, req.headers.origin) ||
      !req.headers['content-type']?.startsWith('application/json')
    ) {
      await fail('blocked')
    } else {
      signal = AbortSignal.timeout(17500)
      const timeout = () => {
        void fail('internal')
      }
      signal.addEventListener('abort', timeout)
      try {
        const chunks = []
        let size = 0
        let oversized = false
        for await (const chunk of req) {
          if ((size += chunk.length) > 131072) {
            oversized = true
            await fail('unsupported')
            break
          }
          chunks.push(chunk)
        }
        if (!oversized && !responseStarted && !res.writableEnded) {
          const body = JSON.parse(Buffer.concat(chunks).toString())
          trace.requestBody = sanitizeTraceValue(body)
          await send(await run(req.url, body, signal, traceContext))
        }
      } catch (e) {
        const code =
          e.message === 'login_required'
            ? 'blocked'
            : ['blocked', 'not_found', 'unsupported'].includes(e.message)
              ? e.message
              : e instanceof SyntaxError || e instanceof TypeError
                ? 'unsupported'
                : 'internal'
        trace.error = {
          code,
          message: truncateTraceText(
            redactText(e instanceof Error ? e.message : String(e)),
          ),
        }
        await fail(code)
      } finally {
        signal.removeEventListener('abort', timeout)
      }
    }
  })
}
