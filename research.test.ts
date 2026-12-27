import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ResearchError, ResearchService } from './research.ts'

const query =
  'Compare Alpha, Beta and Gamma in terms of operating costs and throughput.'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function env(overrides: Record<string, string> = {}) {
  return {
    TAVILY_ENABLED: 'true',
    TAVILY_API_KEY: 'test-tavily-key',
    LLM_PROVIDER: 'groq',
    GROQ_API_KEY: 'test-groq-key',
    GROQ_MODEL: 'test-model',
    LLM_PRICING_JSON: JSON.stringify({
      currency: 'USD',
      source: 'https://pricing.example/provider',
      lastUpdated: '2026-12-01',
      models: {
        'groq/test-model': {
          inputPerMillion: 0.5,
          outputPerMillion: 1.25,
        },
      },
    }),
    ...overrides,
  }
}

function mockProviderFetch(calls: Array<{ url: string; body: any }>) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ url, body })
    if (url.endsWith('/search')) {
      return json({
        results: [
          {
            url: 'https://alpha.example.org/pricing',
            title: 'Alpha compute pricing',
            content: 'Alpha costs $12 and supports 45 requests per second.',
            score: 0.91,
            published_date: '2026-11-01',
            images: [
              {
                url: 'https://images.example.org/alpha.png',
                source_url: 'https://alpha.example.org/pricing',
                description: 'Alpha service pricing diagram',
              },
            ],
          },
          {
            url: 'https://beta.example.org/pricing',
            title: 'Beta compute pricing',
            content: 'Beta costs $18 and supports 60 requests per second.',
            score: 0.89,
          },
          {
            url: 'https://manual.example/fake',
            title: 'Demo manual',
            content: 'Alpha beta gamma operating costs throughput.',
            score: 1,
          },
        ],
        images: [],
      })
    }
    if (url.endsWith('/extract')) {
      const urls = body.urls as string[]
      return json({
        results: urls.map((sourceUrl) => ({
          url: sourceUrl,
          raw_content:
            `# Pricing evidence\n${sourceUrl.includes('alpha') ? 'Alpha costs $12 and supports 45 requests per second.' : 'Beta costs $18 and supports 60 requests per second.'}\n\n` +
            '| Service | Monthly Cost |\n| --- | --- |\n| Alpha | 12 |\n| Beta | 18 |',
          images: [
            {
              url: 'https://images.example.org/table.png',
              source_url: sourceUrl,
              description: 'Service cost comparison table',
            },
          ],
        })),
        failed_results: [],
      })
    }
    if (url.includes('api.groq.com')) {
      assert.equal(init?.headers && new Headers(init.headers).get('authorization'), 'Bearer test-groq-key')
      assert.match(body.messages[1].content, /RETRIEVED EVIDENCE/)
      assert.match(body.messages[1].content, /Alpha costs \$12/)
      assert.match(body.messages[1].content, /https:\/\/alpha\.example\.org\/pricing/)
      return json({
        id: 'request-groq-1',
        choices: [
          {
            message: {
              content:
                'Alpha costs $12 [S1], while Beta costs $18 [S2]. [S99] https://fake.example/link',
            },
          },
        ],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 24,
          total_tokens: 144,
        },
      })
    }
    throw new Error(`Unexpected mocked request: ${url}`)
  }
}

test('web research sends arbitrary queries, retrieved chunks, verified citations and actual usage', async () => {
  const calls: Array<{ url: string; body: any }> = []
  const service = new ResearchService(env(), {
    fetcher: mockProviderFetch(calls) as typeof fetch,
  })
  const result = await service.research(
    { query },
    AbortSignal.timeout(5000),
  )

  assert.equal(result.query, query)
  assert.equal(result.mode, 'web')
  assert.equal(result.understanding.intent, 'comparison')
  assert.ok(result.understanding.entities.includes('Alpha'))
  assert.ok(result.understanding.entities.includes('Gamma'))
  assert.deepEqual(result.subqueries, [
    query,
    'Alpha',
    'Beta',
    'Gamma',
  ])
  assert.equal(result.metrics.searchApiCalls, 4)
  assert.equal(result.metrics.extractionApiCalls, 1)
  assert.ok(calls.filter((call) => call.url.endsWith('/search')).length === 4)
  assert.ok(calls.every((call) => !call.url.includes('manual.example')))
  assert.equal(result.sources.some((source) => source.url.includes('manual.example')), false)
  assert.ok(result.chunks.length >= 2)
  assert.equal(result.provider, 'groq')
  assert.equal(result.usage?.usageIsActual, true)
  assert.equal(result.usage?.inputTokens, 120)
  assert.equal(result.usage?.outputTokens, 24)
  assert.equal(result.usage?.totalTokens, 144)
  assert.equal(result.usage?.tokenCountMethod, 'provider-usage')
  assert.equal(result.usage?.requestId, 'request-groq-1')
  assert.deepEqual(
    result.citations.map((citation) => citation.sourceId),
    ['S1', 'S2'],
  )
  assert.doesNotMatch(result.answer, /S99|https?:\/\//)
  assert.match(result.warnings.join(' '), /unknown source IDs/)
  assert.equal(result.images.length, 2)
  assert.ok(result.tables.length > 0)
  assert.ok(result.charts.length > 0)
  assert.equal(result.usage?.cost?.total, (120 * 0.5 + 24 * 1.25) / 1000000)
  assert.equal(service.usage().requests, 1)
  assert.equal(service.usage().searchApiCalls, 4)
  const callsBeforeCache = calls.length
  const cached = await service.research({ query }, AbortSignal.timeout(5000))
  assert.equal(cached.metrics.cacheHit, true)
  assert.equal(cached.metrics.searchApiCalls, 0)
  assert.equal(cached.metrics.extractionApiCalls, 0)
  assert.notEqual(cached.queryId, result.queryId)
  assert.equal(calls.length, callsBeforeCache)
  assert.equal(service.usage().requests, 1)
  assert.equal(service.usage().cacheHits, 1)
  const refreshed = await service.research(
    { query },
    AbortSignal.timeout(5000),
    true,
  )
  assert.equal(refreshed.metrics.cacheHit, false)
  assert.equal(calls.length, callsBeforeCache + 6)
  assert.equal(service.usage().requests, 2)
})

test('concurrent identical research requests share one provider run', async () => {
  const calls: Array<{ url: string; body: any }> = []
  const service = new ResearchService(env(), {
    fetcher: mockProviderFetch(calls) as typeof fetch,
  })
  const [first, second] = await Promise.all([
    service.research({ query }, AbortSignal.timeout(5000)),
    service.research({ query }, AbortSignal.timeout(5000)),
  ])
  assert.deepEqual(
    [first.metrics.cacheHit, second.metrics.cacheHit].sort(),
    [false, true],
  )
  assert.equal(calls.filter((call) => call.url.endsWith('/search')).length, 4)
  assert.equal(calls.filter((call) => call.url.endsWith('/extract')).length, 1)
  assert.equal(calls.filter((call) => call.url.includes('api.groq.com')).length, 1)
  assert.equal(service.usage().requests, 1)
  assert.equal(service.usage().cacheHits, 1)
})

test('Gemini usage metadata is recorded and Gemini keys are sent only in headers', async () => {
  const calls: Array<{ url: string; init?: RequestInit; body: any }> = []
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ url, init, body })
    if (url.endsWith('/search'))
      return json({
        results: [
          {
            url: 'https://research.example.org/evidence',
            title: 'Evidence source',
            content: 'Cloud research findings include a reliable measured result.',
            score: 0.9,
          },
        ],
      })
    if (url.endsWith('/extract'))
      return json({
        results: [
          {
            url: 'https://research.example.org/evidence',
            raw_content: '# Findings\nCloud research findings include a reliable measured result.',
          },
        ],
      })
    assert.match(url, /:generateContent$/)
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'test-gemini-key')
    assert.equal(new URL(url).searchParams.has('key'), false)
    assert.match(body.contents[0].parts[0].text, /Cloud research findings/)
    return json({
      responseId: 'request-gemini-1',
      candidates: [{ content: { parts: [{ text: 'The measured result is documented [S1].' }] } }],
      usageMetadata: {
        promptTokenCount: 96,
        candidatesTokenCount: 14,
        totalTokenCount: 110,
        cachedContentTokenCount: 8,
        thoughtsTokenCount: 2,
      },
    })
  }
  const service = new ResearchService(
    {
      TAVILY_ENABLED: 'true',
      TAVILY_API_KEY: 'test-tavily-key',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_MODEL: 'test-gemini-model',
    },
    { fetcher: fetcher as typeof fetch },
  )
  const result = await service.research(
    { query: 'Cloud research measured result', provider: 'gemini' },
    AbortSignal.timeout(5000),
  )
  assert.equal(result.provider, 'gemini')
  assert.equal(result.usage?.inputTokens, 96)
  assert.equal(result.usage?.outputTokens, 14)
  assert.equal(result.usage?.cachedInputTokens, 8)
  assert.equal(result.usage?.reasoningTokens, 2)
  assert.equal(result.usage?.requestId, 'request-gemini-1')
  assert.equal(calls.length, 3)
})

test('the configured alternate provider answers when Gemini times out', async () => {
  const calls: Array<{ url: string; body: any }> = []
  const groqFetch = mockProviderFetch(calls) as typeof fetch
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('generativelanguage.googleapis.com'))
      throw new DOMException('Request timed out', 'TimeoutError')
    return groqFetch(input, init)
  }
  const service = new ResearchService(
    env({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_MODEL: 'test-gemini-model',
    }),
    { fetcher: fetcher as typeof fetch },
  )
  const result = await service.research(
    { query },
    AbortSignal.timeout(5000),
  )
  assert.equal(result.provider, 'groq')
  assert.match(result.warnings.join(' '), /gemini timed out.*groq fallback/i)
  assert.equal(result.metrics.cacheHit, false)
})

test('an upstream model timeout is reported as a gateway timeout', async () => {
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/search'))
      return json({
        results: [{
          url: 'https://facts.example.org/page',
          title: 'Facts',
          content: 'A natural language model processes text and language.',
          score: 0.9,
        }],
      })
    if (url.endsWith('/extract'))
      return json({
        results: [{
          url: 'https://facts.example.org/page',
          raw_content: '# Facts\nA natural language model processes text and language.',
        }],
      })
    assert.match(url, /:generateContent$/)
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'test-gemini-key')
    throw new DOMException('Request timed out', 'TimeoutError')
  }
  const service = new ResearchService(
    env({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_MODEL: 'test-gemini-model',
      GROQ_API_KEY: '',
      GROQ_MODEL: '',
      LLM_FALLBACK_PROVIDER: '',
    }),
    { fetcher: fetcher as typeof fetch },
  )
  await assert.rejects(
    service.research(
      { query: 'What is a natural language model?' },
      AbortSignal.timeout(5000),
    ),
    (error: unknown) =>
      error instanceof ResearchError &&
      error.code === 'upstream_timeout' &&
      error.status === 504,
  )
})

test('Gemini countTokens fallback is explicit and not labelled as reported usage', async () => {
  const requested: string[] = []
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    requested.push(url)
    if (url.endsWith('/search'))
      return json({
        results: [
          {
            url: 'https://facts.example.org/page',
            title: 'Cloud facts',
            content: 'Cloud service records establish the observed facts.',
            score: 0.9,
          },
        ],
      })
    if (url.endsWith('/extract'))
      return json({
        results: [
          {
            url: 'https://facts.example.org/page',
            raw_content: '# Facts\nCloud service records establish the observed facts.',
          },
        ],
      })
    if (url.endsWith(':generateContent'))
      return json({
        candidates: [{ content: { parts: [{ text: 'The records establish the facts [S1].' }] } }],
      })
    assert.ok(url.endsWith(':countTokens'))
    const body = JSON.parse(String(init?.body))
    return json({ totalTokens: body.systemInstruction ? 50 : 12 })
  }
  const service = new ResearchService(
    {
      TAVILY_ENABLED: 'true',
      TAVILY_API_KEY: 'test-tavily-key',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_MODEL: 'test-gemini-model',
    },
    { fetcher: fetcher as typeof fetch },
  )
  const result = await service.research(
    { query: 'Cloud service records facts' },
    AbortSignal.timeout(5000),
  )
  assert.equal(result.usage?.tokenCountMethod, 'provider-count-api')
  assert.equal(result.usage?.usageIsActual, false)
  assert.equal(result.usage?.inputTokens, 50)
  assert.equal(result.usage?.outputTokens, 12)
  assert.ok(requested.some((url) => url.endsWith(':countTokens')))
})

test('missing provider keys and Tavily failures return actionable errors', async () => {
  let calls = 0
  const noProvider = new ResearchService(
    { TAVILY_ENABLED: 'true', TAVILY_API_KEY: 'test-key' },
    {
      fetcher: async () => {
        calls++
        return json({})
      },
    },
  )
  await assert.rejects(
    noProvider.research({ query: 'A natural language question' }, AbortSignal.timeout(1000)),
    (error: unknown) =>
      error instanceof ResearchError &&
      error.code === 'provider_not_configured' &&
      /GEMINI_API_KEY/.test(error.message),
  )
  assert.equal(calls, 0)

  const failedSearch = new ResearchService(env(), {
    fetcher: async () => json({ message: 'provider error' }, 401),
  })
  await assert.rejects(
    failedSearch.research({ query: 'A natural language question' }, AbortSignal.timeout(1000)),
    (error: unknown) =>
      error instanceof ResearchError &&
      error.code === 'upstream_error' &&
      !error.message.includes('test-groq-key'),
  )
})

test('empty web results do not invoke extraction or the LLM', async () => {
  const calls: string[] = []
  const service = new ResearchService(env(), {
    fetcher: async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      assert.ok(url.endsWith('/search'))
      return json({ results: [] })
    },
  })
  const result = await service.research(
    { query: 'A question with no matching web sources' },
    AbortSignal.timeout(1000),
  )
  assert.equal(result.sources.length, 0)
  assert.equal(result.usage, null)
  assert.equal(calls.length, 1)
  assert.equal(result.metrics.extractionApiCalls, 0)
})

test('invalid research mode is rejected before contacting providers', async () => {
  let calls = 0
  const service = new ResearchService(env(), {
    fetcher: async () => {
      calls++
      return json({})
    },
  })
  await assert.rejects(
    service.research(
      { query: 'A natural language question', mode: 'typo' },
      AbortSignal.timeout(1000),
    ),
    (error: unknown) =>
      error instanceof ResearchError && error.code === 'invalid_mode',
  )
  assert.equal(calls, 0)
})

test('invalid RAG numeric configuration is rejected before contacting providers', async () => {
  let calls = 0
  const service = new ResearchService(env({ RAG_CHUNK_SIZE: 'not-a-number' }), {
    fetcher: async () => {
      calls++
      return json({})
    },
  })
  await assert.rejects(
    service.research({ query: 'A natural language question' }, AbortSignal.timeout(1000)),
    (error: unknown) =>
      error instanceof ResearchError && error.code === 'invalid_configuration',
  )
  assert.equal(calls, 0)
})

test('local-index research is separate and labels fictional sources as demo data', async () => {
  const service = new ResearchService(
    {
      LLM_PROVIDER: 'groq',
      GROQ_API_KEY: 'test-groq-key',
      GROQ_MODEL: 'test-model',
    },
    {
      index: [
        {
          url: 'https://manual.example/freight',
          title: 'Freight cutoff guide',
          html: '<main><h1>Freight cutoff guide</h1><p>Freight cutoff is at 4 PM each weekday.</p></main>',
        },
      ],
      fetcher: async (_input, init) => {
        const body = JSON.parse(String(init?.body))
        assert.match(body.messages[1].content, /4 PM/)
        return json({
          id: 'local-model-call',
          choices: [{ message: { content: 'The cutoff is 4 PM on weekdays [S1].' } }],
          usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 },
        })
      },
    },
  )
  const result = await service.research(
    { query: 'Freight cutoff time', mode: 'local-index' },
    AbortSignal.timeout(1000),
  )
  assert.equal(result.mode, 'local-index')
  assert.equal(result.sources[0].provenance, 'local-index')
  assert.match(result.warnings.join(' '), /fictional demo sources/)
  assert.equal(result.metrics.searchApiCalls, 0)
})
