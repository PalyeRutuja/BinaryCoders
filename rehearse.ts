// Offline protocol rehearsal. No hosted service, real pass or scored tasks.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const script = '.local/run-benchmark.sh'
assert.equal(
  createHash('sha256').update(readFileSync(script)).digest('hex'),
  '5bf5f8fd7e2edb127a944a6e6db51afa4cf689e4e47990a61598f1708cea298c',
)
const contract = 'agent-search/1'
const query = 'Freight cutoff'
let stage = 0,
  url,
  slice_id,
  failure,
  issued = false
const service = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const data = raw ? JSON.parse(raw) : {}
    const send = (obj) => res.end(JSON.stringify(obj))
    if (req.url === '/v1/runs') {
      assert.equal(data.kind, 'practice')
      assert.equal(data.teamName, 'Local team')
      assert.equal(data.email, 'offline@example.invalid')
      assert.equal(data.contract, contract)
      return send({ runId: 'local', runKey: 'mock' })
    }
    assert.equal(req.headers.authorization, 'Bearer mock')
    if (req.url === '/v1/runs/local') {
      assert.equal(stage, 3)
      return send({ state: 'graded' })
    }
    assert.equal(req.url, '/v1/runs/local/steps')
    for (const reply of data.replies) {
      assert.equal(reply.callId, String(stage))
      assert.ok(!reply.failure && !reply.body.error)
      if (stage === 0) {
        url = reply.body.results[0].url
        assert.equal(url, 'https://manual.example/freight')
      }
      if (stage === 1) slice_id = reply.body.outline[0].slice_id
      if (stage === 2) assert.match(reply.body.content, /45 minutes/)
      stage++
      issued = false
    }
    const paths = ['/find', '/inspect', '/open']
    const fields = [
      { query, role: null, freshness: null },
      { url, query },
      { url, slice_id },
    ]
    const calls =
      stage === 3 || issued
        ? []
        : [
            {
              callId: String(stage),
              path: paths[stage],
              body: { contract, ...fields[stage] },
              maxBytes: stage === 2 ? 262144 : 65536,
              timeoutMs: 20000,
            },
          ]
    issued = true
    send({
      state: stage === 3 ? 'graded' : 'running',
      place: null,
      progress: { done: stage, total: 3 },
      calls,
      pollAfterMs: 100,
    })
  } catch (e) {
    failure = e
    res.writeHead(400)
    res.end('{"error":{"message":"Local protocol mismatch"}}')
  }
})
service.listen(0, '127.0.0.1')
await once(service, 'listening')
const serviceAddress = service.address()
if (!serviceAddress || typeof serviceAddress === 'string')
  throw Error('Mock service did not bind to a TCP port.')
try {
  const env = {
    ...process.env,
    BENCHMARK_URL: 'http://127.0.0.1:' + serviceAddress.port,
    MODE: 'practice',
    TEAM_NAME: 'Local team',
    EMAIL: 'offline@example.invalid',
    RESUME: '',
    NAME: 'Offline',
    ENGINE_NAME: 'Offline',
    ENGINE_CMD: 'npx tsx server.ts',
    SEARCH_INDEX: 'demo.json',
    PORT: '18788',
    TAVILY_ENABLED: 'false',
    TAVILY_API_KEY: '',
  }
  const bash =
    process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
  const child = spawn(bash, [script], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const [code] = await once(child, 'exit')
  if (failure) throw failure
  assert.equal(code, 0)
  assert.equal(stage, 3)
  console.log(
    'Local rehearsal passed: official runner, mock service, 3 endpoints. No hosted score.',
  )
} finally {
  service.close()
}
