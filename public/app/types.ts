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

export interface EngineWarning {
  code: string
  detail?: string
}

export interface EvidenceOutlineItem {
  slice_id: string
  kind: string
  title: string
  tokens?: number
}

export interface EngineReply {
  error?: EngineError
  results?: SearchResult[]
  outline?: EvidenceOutlineItem[]
  warnings?: EngineWarning[]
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
  research?: ResearchResponse
}

export interface RoleOption {
  value: string
  label: string
  description: string
}

export interface ResearchSource {
  id: string
  url: string
  title: string
  domain: string
  snippet: string
  publishedDate?: string
  provenance: 'tavily' | 'local-index'
  extracted: boolean
  score: number
}

export interface ResearchChunk {
  id: string
  sourceId: string
  url: string
  title: string
  domain: string
  heading: string
  text: string
  estimatedTokens: number
  score: number
  kind: string
}

export interface ResearchUsage {
  provider: 'gemini' | 'groq'
  model: string
  requestId: string
  queryId: string
  timestamp: string
  inputTokens: number
  contextTokens: number
  systemPromptTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  tokenCountMethod: 'provider-usage' | 'provider-count-api' | 'character-estimate'
  usageIsActual: boolean
  latencyMs: number
  cost: null | {
    total: number
    currency: string
    isEstimated: boolean
    pricingSource: string
    pricingLastUpdated: string
  }
}

export interface ResearchResponse {
  query: string
  queryId: string
  mode: 'web' | 'local-index'
  subqueries: string[]
  understanding: {
    intent: 'comparison' | 'analysis' | 'explanation' | 'general'
    keywords: string[]
    entities: string[]
    dates: string[]
    locations: string[]
    constraints: string[]
  }
  answer: string
  provider: 'gemini' | 'groq' | null
  model: string | null
  citations: Array<{ sourceId: string; title: string; url: string }>
  sources: ResearchSource[]
  chunks: ResearchChunk[]
  images: Array<{
    url: string
    sourceUrl: string
    alt: string
    attribution: string
    sourceId: string
  }>
  tables: Array<{
    title: string
    headers: string[]
    rows: string[][]
    sourceId: string
    sourceUrl: string
  }>
  charts: Array<{
    type: 'bar' | 'line'
    title: string
    xAxisLabel: string
    yAxisLabel: string
    unit: string
    labels: string[]
    values: number[]
    sourceId: string
    sourceUrl: string
  }>
  usage: ResearchUsage | null
  warnings: string[]
  metrics: {
    searchApiCalls: number
    extractionApiCalls: number
    retrievedChunks: number
    selectedChunks: number
    cacheHit: boolean
  }
}

export interface ServiceHealth {
  provider: string
  tavilyConfigured: boolean
  providers: Record<string, { configured: boolean; model: string | null }>
  localIndexAvailable: boolean
}

export interface SessionUsage {
  scope: string
  requests: number
  promptTokens: number
  outputTokens: number
  totalTokens: number
  estimatedCost: number | null
  currency: string
  averageTokensPerRequest: number
  averageLatencyMs: number
  searchApiCalls: number
  extractionApiCalls: number
  retrievedChunks: number
  selectedChunks: number
  cacheHits: number
  cacheMisses: number
}
