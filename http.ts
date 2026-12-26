import { createServer } from 'node:http'
import type { EngineReply, EngineRunner } from './contracts.ts'

export function engineServer(run: EngineRunner) {
  return createServer(async (req, res) => {
    const send = (data: EngineReply) => {
      if (res.writableEnded) return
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
    const fail = (code) =>
      send({ error: { code, message: 'Request could not be completed.' } })
    if (
      req.method !== 'POST' ||
      req.headers.origin ||
      !['localhost', '127.0.0.1'].includes(req.headers.host?.split(':')[0]) ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      return fail('blocked')
    const signal = AbortSignal.timeout(17500)
    const timeout = () => fail('internal')
    signal.addEventListener('abort', timeout)
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > 131072) return fail('unsupported')
        chunks.push(chunk)
      }
      send(
        await run(
          req.url,
          JSON.parse(Buffer.concat(chunks).toString()),
          signal,
        ),
      )
    } catch (e) {
      fail(
        e.message === 'login_required'
          ? 'blocked'
          : ['blocked', 'not_found', 'unsupported'].includes(e.message)
            ? e.message
            : e instanceof SyntaxError || e instanceof TypeError
              ? 'unsupported'
              : 'internal',
      )
    } finally {
      signal.removeEventListener('abort', timeout)
    }
  })
}
