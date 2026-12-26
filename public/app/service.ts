import type { EngineReply, SearchResult } from './types.ts'
import { API_BASE, CONTRACT, CACHE_TTL_MS, REQUEST_TIMEOUT_MS } from './config.ts'

export interface SearchError {
  code: string
  message: string
}

interface CacheEntry {
  data: EngineReply
  expires: number
}

export class SearchService {
  private base: string
  private cache = new Map<string, CacheEntry>()

  constructor(base = API_BASE) {
    this.base = base
  }

  private cacheKey(query: string, role: string): string {
    return `${role}\u0000${query}`
  }

  async search(
    query: string,
    role: string,
  ): Promise<{ results: SearchResult[]; latencyMs: number; fromCache: boolean }> {
    const key = this.cacheKey(query, role)
    const cached = this.cache.get(key)
    if (cached && cached.expires > Date.now()) {
      return { results: cached.data.results ?? [], latencyMs: 0, fromCache: true }
    }

    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    const start = performance.now()

    try {
      const res = await fetch(`${this.base}/find`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contract: CONTRACT,
          query,
          role,
        }),
        signal: controller.signal,
      })

      const data: EngineReply = await res.json()

      if (data.error) {
        throw new Error(data.error.message || 'Request failed')
      }

      const results: SearchResult[] = data.results ?? []
      const latencyMs = Math.round(performance.now() - start)

      this.cache.set(key, { data, expires: Date.now() + CACHE_TTL_MS })

      return { results, latencyMs, fromCache: false }
    } catch (err: unknown) {
      clearTimeout(deadline)
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Request timed out. Try again.')
      }
      if (err instanceof TypeError && err.message === 'Failed to fetch') {
        throw new Error('Backend is unreachable. Is the search server running?')
      }
      if (err instanceof Error && err.message.startsWith('Request failed')) {
        throw new Error(err.message)
      }
      throw err instanceof Error ? err : new Error(String(err))
    }
  }

  clearCache(): void {
    this.cache.clear()
  }
}

export const searchService = new SearchService()
