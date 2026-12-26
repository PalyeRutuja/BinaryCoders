import type {
  EngineReply,
  ResearchResponse,
  SearchResult,
  ServiceHealth,
  SessionUsage,
} from './types.ts'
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

  private async post<T>(
    path: string,
    body: Record<string, unknown>,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await fetch(`${this.base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      const data = (await response.json()) as T & EngineReply

      if (!response.ok || data.error) {
        throw new Error(
          data.error?.message || `Request failed (${response.status})`,
        )
      }
      return data
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Request timed out. Try again.')
      }
      if (err instanceof TypeError && err.message === 'Failed to fetch') {
        throw new Error('Backend is unreachable. Is the search server running?')
      }
      throw err instanceof Error ? err : new Error(String(err))
    } finally {
      clearTimeout(deadline)
    }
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

    const start = performance.now()
    const data = await this.post<EngineReply>('/find', {
      contract: CONTRACT,
      query,
      role,
    })
    const results = data.results ?? []
    const latencyMs = Math.round(performance.now() - start)

    this.cache.set(key, { data, expires: Date.now() + CACHE_TTL_MS })

    return { results, latencyMs, fromCache: false }
  }

  async inspect(url: string, query: string): Promise<EngineReply> {
    return this.post<EngineReply>('/inspect', {
      contract: CONTRACT,
      url,
      query,
    })
  }

  async open(url: string, sliceId: string): Promise<EngineReply> {
    return this.post<EngineReply>('/open', {
      contract: CONTRACT,
      url,
      slice_id: sliceId,
    })
  }

  async research(
    query: string,
    mode: 'web' | 'local-index',
    role: string,
    provider?: string,
    forceRefresh = false,
  ): Promise<ResearchResponse> {
    return this.post<ResearchResponse>(
      '/research',
      { query, mode, role, forceRefresh, ...(provider ? { provider } : {}) },
      90000,
    )
  }

  async health(): Promise<ServiceHealth> {
    const response = await fetch(`${this.base}/health`, {
      cache: 'no-store',
    })
    const data = (await response.json()) as ServiceHealth
    if (!response.ok)
      throw new Error(`Health request failed (${response.status}).`)
    return data
  }

  async usage(): Promise<SessionUsage> {
    const response = await fetch(`${this.base}/usage`, {
      cache: 'no-store',
    })
    const data = (await response.json()) as SessionUsage
    if (!response.ok)
      throw new Error(`Usage request failed (${response.status}).`)
    return data
  }

  clearCache(): void {
    this.cache.clear()
  }
}

export const searchService = new SearchService()
