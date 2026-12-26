import type { SearchResult } from './types.ts'

export const CHARS_PER_TOKEN = 4

export function estimateTokens(text: string): { tokens: number; chars: number; approximate: boolean } {
  const chars = text.length
  const tokens = Math.ceil(chars / CHARS_PER_TOKEN)
  return { tokens, chars, approximate: true }
}

export function estimateTokensFromResults(
  results: readonly SearchResult[],
): { tokens: number; chars: number; approximate: boolean } {
  let chars = 0
  for (const r of results) {
    chars += r.title?.length ?? 0
    chars += r.snippet?.length ?? 0
    chars += r.content?.length ?? 0
    chars += r.url.length
  }
  return estimateTokens(String(chars))
}

export function formatTokens(n: number): string {
  return n.toLocaleString('en-US')
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
