import { createEngine } from './engine.ts'
import { isAllowedLocalRequest } from './http.ts'
import { readFileSync, statSync, createReadStream, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { createServer, IncomingMessage, ServerResponse } from 'node:http'
import type { EngineReply } from './contracts.ts'
import { ResearchError, ResearchService } from './research.ts'

if (existsSync('.env')) process.loadEnvFile('.env')

type JsonResponse = ServerResponse

const indexPath = process.env.SEARCH_INDEX
const index = indexPath ? JSON.parse(readFileSync(indexPath, 'utf8')) : []
const tavilyEnabled =
  process.env.TAVILY_ENABLED === 'true' && Boolean(process.env.TAVILY_API_KEY)
const allowedQueryCount = (process.env.PUBLIC_QUERIES || '')
  .split('|')
  .map((query) => query.trim())
  .filter(Boolean).length
console.log(
  `SEARCH_INDEX=${indexPath || '(unset)'} rows=${Array.isArray(index) ? index.length : 'invalid'} TAVILY_ENABLED=${tavilyEnabled} allowlisted_queries=${allowedQueryCount}`,
)
const run = createEngine({ index })
const research = new ResearchService(process.env, { index })
const port = Number(process.env.PORT || 8787)
const PUBLIC_DIR = join(process.cwd(), 'public')

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

function sendFile(req: IncomingMessage, res: ServerResponse, filePath: string) {
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not found')
    return
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not found')
    return
  }
  const ext = extname(filePath)
  res.writeHead(200, {
    'content-type': mime[ext] || 'application/octet-stream',
    'cache-control': 'no-cache',
  })
  createReadStream(filePath).pipe(res)
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(data))
}

async function readJson(req: IncomingMessage, maxBytes = 131072) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new ResearchError('Request too large.', 'request_too_large', 413)
    chunks.push(Buffer.from(chunk))
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ResearchError('Invalid JSON request body.', 'invalid_json', 400)
  }
}

function allowedApiRequest(req: IncomingMessage) {
  return isAllowedLocalRequest(req.headers.host, req.headers.origin)
}

async function handleResearch(req: IncomingMessage, res: ServerResponse) {
  if (
    req.method !== 'POST' ||
    !allowedApiRequest(req) ||
    !req.headers['content-type']?.startsWith('application/json')
  ) {
    sendJson(res, 403, {
      error: { code: 'blocked', message: 'Request blocked.' },
    })
    return
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 90000)
  req.on('aborted', () => controller.abort())
  try {
    const body = await readJson(req)
    if (
      body === null ||
      typeof body !== 'object' ||
      typeof body.query !== 'string'
    ) {
      throw new ResearchError('A query string is required.', 'invalid_query', 400)
    }
    const result = await research.research(
      {
        query: body.query,
        mode: typeof body.mode === 'string' ? body.mode : undefined,
        role: typeof body.role === 'string' ? body.role : undefined,
        provider: typeof body.provider === 'string' ? body.provider : undefined,
      },
      controller.signal,
      body.forceRefresh === true,
    )
    sendJson(res, 200, result)
  } catch (error) {
    if (res.writableEnded) return
    if (error instanceof ResearchError) {
      sendJson(res, error.status, {
        error: { code: error.code, message: error.message },
      })
    } else if (controller.signal.aborted) {
      sendJson(res, 504, {
        error: {
          code: 'request_timeout',
          message: 'Research request timed out.',
        },
      })
    } else {
      sendJson(res, 500, {
        error: {
          code: 'internal',
          message: 'Research request could not be completed.',
        },
      })
    }
  } finally {
    clearTimeout(timeout)
  }
}

async function handleJson(req: IncomingMessage, res: any) {
  // Preserve backend security guards from original engineServer:
  // POST only, no Origin header, localhost/127.0.0.1 host, application/json content-type.
  if (
    req.method !== 'POST' ||
    !isAllowedLocalRequest(req.headers.host, req.headers.origin) ||
    !req.headers['content-type']?.startsWith('application/json')
  ) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'blocked', message: 'Request blocked.' } }))
    return
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    if ((size += chunk.length) > 131072) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'unsupported', message: 'Request too large.' } }))
      return
    }
    chunks.push(chunk as Buffer)
  }
  let body: any
  try {
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'unsupported', message: 'Invalid JSON.' } }))
    return
  }
  const signal = AbortSignal.timeout(17500)
  const timeout = () => {
    if (!res.writableEnded) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'internal', message: 'Request could not be completed.' } }))
    }
  }
  signal.addEventListener('abort', timeout)
  try {
    const data: EngineReply = await run(req.url, body, signal)
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(data))
  } catch (e: any) {
    if (!res.writableEnded) {
      const code =
        e.message === 'login_required'
          ? 'blocked'
          : ['blocked', 'not_found', 'unsupported'].includes(e.message)
            ? e.message
            : e instanceof SyntaxError || e instanceof TypeError
              ? 'unsupported'
              : 'internal'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code, message: 'Request could not be completed.' } }))
    }
  } finally {
    signal.removeEventListener('abort', timeout)
  }
}

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname
  if (pathname === '/research' || pathname === '/api/research') {
    await handleResearch(req, res)
    return
  }
  if (
    pathname === '/health' ||
    pathname === '/api/health' ||
    pathname === '/usage' ||
    pathname === '/api/usage'
  ) {
    if (req.method !== 'GET' || !allowedApiRequest(req)) {
      sendJson(res, 403, {
        error: { code: 'blocked', message: 'Request blocked.' },
      })
      return
    }
    sendJson(
      res,
      200,
      pathname === '/health' || pathname === '/api/health'
        ? research.health()
        : research.usage(),
    )
    return
  }
  if (req.method === 'GET') {
    const url = new URL(req.url || '', 'http://localhost')
    let path = url.pathname === '/' ? '/index.html' : url.pathname
    // SPA fallback: unknown routes serve index.html so client-side navigation works
    const filePath = join(PUBLIC_DIR, path)
    let stat
    try {
      stat = statSync(filePath)
    } catch {
      sendFile(req, res, join(PUBLIC_DIR, 'index.html'))
      return
    }
    if (stat.isFile()) {
      sendFile(req, res, filePath)
    } else {
      sendFile(req, res, join(PUBLIC_DIR, 'index.html'))
    }
    return
  }
  // All non-GET requests go to the JSON search engine (localhost-only, no Origin header).
  await handleJson(req, res)
})

server.listen(port, '127.0.0.1', () => console.log('Listening on 127.0.0.1:' + port))
