import { createEngine } from './engine.ts'
import { readFileSync, statSync, createReadStream } from 'node:fs'
import { join, extname } from 'node:path'
import { createServer, IncomingMessage, ServerResponse } from 'node:http'
import type { EngineReply } from './contracts.ts'

type JsonResponse = ServerResponse

const index = process.env.SEARCH_INDEX
  ? JSON.parse(readFileSync(process.env.SEARCH_INDEX, 'utf8'))
  : []
const run = createEngine({ index })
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

async function handleJson(req: IncomingMessage, res: any) {
  // Preserve backend security guards from original engineServer:
  // POST only, no Origin header, localhost/127.0.0.1 host, application/json content-type.
  if (
    req.method !== 'POST' ||
    req.headers.origin ||
    !['localhost', '127.0.0.1'].includes(req.headers.host?.split(':')[0] || '') ||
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
