export interface IndexedDocument {
  url: string
  title?: string
  content?: string
  html?: string
  date?: string
  [key: string]: unknown
}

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

export interface EvidenceSlice {
  slice_id: string
  kind: string
  title: string
  content: string
  tokens?: number
  [key: string]: unknown
}

export interface OutlineItem {
  slice_id: string
  kind: string
  title: string
  tokens?: number
  [key: string]: unknown
}

export interface Warning {
  code: string
  detail?: string
  [key: string]: unknown
}

export interface OutlineView {
  outline: OutlineItem[]
  warnings: Warning[]
  [key: string]: unknown
}

export interface ExtractedDocument {
  date?: string | null
  warnings: Warning[]
  slices: EvidenceSlice[]
  anchored?: Set<string>
  subject: string
  documentTitle?: string
  catalog?: string
  indexed?: boolean
  reference?: boolean
  paragraphs?: string[]
  history?: string[]
  views?: Map<string, EvidenceSlice>
}

export interface EngineRequest {
  contract?: string
  query?: string
  role?: string | null
  freshness?: { max_age_days: number } | null
  source?: { search_url?: string; [key: string]: unknown }
  account?: { login_url: string; cookie?: string }
  url?: string
  slice_id?: string
  [key: string]: unknown
}

export interface EngineReply {
  error?: { code: string; message: string }
  results?: SearchResult[]
  outline?: OutlineItem[]
  warnings?: Warning[]
  content?: string
  slice_id?: string
  kind?: string
  [key: string]: unknown
}

export interface NetworkResponse {
  status: number
  headers: Record<string, string | undefined>
  text: string
  url?: string
  partial?: boolean
}

export interface NetworkRequestOptions {
  cookie?: string
  body?: string
  type?: string
  signal?: AbortSignal
}

export type EngineRunner = (
  path: string | undefined,
  body: EngineRequest,
  signal?: AbortSignal,
  trace?: EngineTraceContext,
) => Promise<EngineReply>

export interface EngineTraceContext {
  branch?: string
  candidateUrls?: string[]
}

export interface EngineOptions {
  transport?: (
    url: string,
    options?: NetworkRequestOptions,
  ) => Promise<NetworkResponse>
  search?: (query: string, signal?: AbortSignal) => Promise<SearchResult[]>
  index?: IndexedDocument[]
}
