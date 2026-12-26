import type { RoleOption } from './types.ts'

export const API_BASE = ''
export const CONTRACT = 'agent-search/1'
export const DEFAULT_ROLE = 'general'
export const ESTIMATED_TOKENS_PER_CHAR = 4
export const BASELINE_CONTEXT_TOKENS = 50000
export const PRICE_PER_1K_TOKENS_USD = 0.003
export const CACHE_TTL_MS = 300000
export const REQUEST_TIMEOUT_MS = 17500

export const ROLES: RoleOption[] = [
  { value: 'general', label: 'General', description: 'Balanced retrieval across all topics' },
  { value: 'finance', label: 'Finance', description: 'Cost, pricing, and billing signals' },
  { value: 'engineering', label: 'Engineering', description: 'Technical limits, runtime, quotas' },
  { value: 'security', label: 'Security', description: 'Isolation, sandbox, compliance signals' },
  { value: 'research', label: 'Research', description: 'Citations, evidence, source depth' },
  { value: 'custom', label: 'Custom', description: 'Enter your own role context' },
]

export const STORAGE_KEY = 'binary-engine-conversations'
export const MAX_HISTORY = 50
export const ROLE_COMPARE_ROLES = ['finance', 'engineering', 'security'] as const
