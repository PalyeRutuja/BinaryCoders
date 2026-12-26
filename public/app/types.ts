export interface SearchResult {
  url: string
  title?: string
  content?: string
  snippet?: string
  description?: string
  date?: string
  published_date?: string
  updated_at?: string
  trust?: number
  why?: string
  [key: string]: unknown
}

export interface EngineError {
  code: string
  message: string
}

export interface EngineReply {
  error?: EngineError
  results?: SearchResult[]
  outline?: unknown[]
  warnings?: unknown[]
  content?: string
  slice_id?: string
  kind?: string
  [key: string]: unknown
}

export interface Conversation {
  id: string
  title: string
  query: string
  role: string
  results: SearchResult[]
  latencyMs: number
  timestamp: number
  loading: boolean
  error: string | null
}

export interface RoleOption {
  value: string
  label: string
  description: string
}

export interface EfficiencyMetrics {
  queryLength: number
  resultCount: number
  estimatedRetrievedTokens: number
  baselineTokens: number
  estimatedAvoidedTokens: number
  reductionPercent: number
  actualLlmCalls: number
  actualSearchRequests: number
  llmCallsAvoided: number
  estimatedCostAvoidedUsd: number
  pricePer1kTokensUsd: number
  tokensAvoidedPerSearch: number
}
