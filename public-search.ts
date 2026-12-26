// Only explicitly approved public queries may leave the server.
interface PublicSearchResponse {
  ok: boolean
  json(): Promise<{ results: import('./contracts.ts').SearchResult[] }>
}

type PublicSearchSender = (
  url: string,
  options: Omit<RequestInit, 'body'> & { body: string },
) => Promise<PublicSearchResponse>

export function publicSearch(
  env: Record<string, string | undefined>,
  send: PublicSearchSender = fetch,
) {
  const key = env.TAVILY_API_KEY
  const allowed = new Set(
    (env.PUBLIC_QUERIES || '')
      .split('|')
      .map((q) => q.trim())
      .filter(Boolean),
  )
  let remaining = 100
  const cache = new Map()
  return async (query, signal) => {
    if (!key || env.TAVILY_ENABLED !== 'true' || !allowed.has(query)) return []
    if (cache.get(query)?.expires > Date.now()) return cache.get(query).rows
    if (remaining <= 0) return []
    remaining--
    const res = await send('https://api.tavily.com/search', {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: 10,
        include_answer: false,
      }),
    })
    if (!res.ok) throw Error('blocked')
    const { results } = await res.json()
    cache.set(query, { rows: results, expires: Date.now() + 300000 })
    return results
  }
}
