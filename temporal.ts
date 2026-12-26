const months =
  'january february march april may june july august september october november december'.split(
    ' ',
  )
const pattern =
  /\b(?:\d{4}[-/]\d\d[-/]\d\d|\d{1,2}\s+[a-z]{3,9}\.?\s+\d{4}|[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})\b/gi
function normalized(text) {
  return String(text)
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi, '$1')
    .replace(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g, '$3-$2-$1')
}
function iso(text) {
  const value = parseDate(text)
  if (!value || !Number.isFinite(Date.parse(value))) return null
  return new Date(value).toISOString().startsWith(value) ? value : null
}
function parseDate(text) {
  if (/^\d{4}[-/]/.test(text)) return text.replaceAll('/', '-')
  const parts = text.toLowerCase().replace(/[,.]/g, '').split(/\s+/)
  const month = parts.find((w) => /^[a-z]/.test(w))
  const number = months.findIndex((m) => m.startsWith(month.slice(0, 3))) + 1
  if (!number) return null
  return [
    parts[2],
    String(number).padStart(2, '0'),
    (parts[0] === month ? parts[1] : parts[0]).padStart(2, '0'),
  ].join('-')
}
function sameMonthRange(clause) {
  const m1 = clause.match(
    /\b(\d{1,2})\s*(?:through|until|to|–|—|-)\s*(\d{1,2})\s+([a-z]{3,9})\.?\s+(\d{4})\b/i,
  )
  if (m1) {
    const a = iso(`${m1[1]} ${m1[3]} ${m1[4]}`),
      b = iso(`${m1[2]} ${m1[3]} ${m1[4]}`)
    if (a && b) return [a, b]
  }
  const m2 = clause.match(
    /\b([a-z]{3,9})\.?\s+(\d{1,2})\s*(?:through|until|to|–|—|-)\s*(\d{1,2}),?\s+(\d{4})\b/i,
  )
  if (m2) {
    const a = iso(`${m2[1]} ${m2[2]} ${m2[4]}`),
      b = iso(`${m2[1]} ${m2[3]} ${m2[4]}`)
    if (a && b) return [a, b]
  }
  return null
}
export function asOf(query) {
  const raw = normalized(query).match(pattern)?.map(iso).filter(Boolean).at(-1)
  return raw ?? null
}
function monthWindow(clause) {
  const m = clause.match(
    /\b(?:during|for|in|throughout|effective|all of|month of)\s+([a-z]{3,9})\.?\s+(\d{4})\b/i,
  )
  if (!m) return null
  const idx = months.findIndex((x) =>
    x.startsWith(m[1].toLowerCase().slice(0, 3)),
  )
  if (idx < 0) return null
  const mm = String(idx + 1).padStart(2, '0')
  return [`${m[2]}-${mm}-01`, `${m[2]}-${mm}-31`]
}
function clauseScore(clause, target) {
  const sm =
    sameMonthRange(clause) || (!clause.match(pattern) && monthWindow(clause))
  if (sm)
    return target >= sm[0] &&
      (target < sm[1] || (target === sm[1] && !/until/i.test(clause)))
      ? 5
      : -4
  const dates = [...clause.matchAll(pattern)]
    .map((m) => ({
      value: iso(m[0]),
      index: m.index,
      end: m.index + m[0].length,
      prefix: clause.slice(Math.max(0, m.index - 55), m.index),
    }))
    .filter((d) => d.value)
  if (!dates.length) return null
  if (dates.length >= 2) {
    for (let i = 0; i < dates.length - 1; i++) {
      const gap = clause.slice(dates[i].end, dates[i + 1].index)
      if (
        /^\s*(?:[,;]?\s*(?:normal(?:\s+\w+){0,2}\s+)?(?:resum(?:es|ing)|reverts?|reverting|ends?|ending|expires?|expiring)(?:\s+on)?|through|until|to|and|–|—|-)\s*$/i.test(
          gap,
        )
      ) {
        const d1 = dates[i].value,
          d2 = dates[i + 1].value
        return target >= d1 &&
          (target < d2 || (target === d2 && !/until|resum|revert/i.test(gap)))
          ? 5
          : -4
      }
    }
  }
  let start, end
  for (const { value, prefix } of dates) {
    if (/\b(?:before|prior to|until)\s*$/i.test(prefix) && target >= value)
      return -4
    if (/\bafter\s*$/i.test(prefix) && !/on or after\s*$/i.test(prefix)) {
      if (target <= value) return -4
      start = value
      continue
    }
    if (
      /(?:through|until|expires?(?:\s+on)?|ending(?:\s+on)?|ends(?:\s+on)?|to|before|prior to|ceases?(?:\s+on)?|–|—|-)\s*[:\-]?\s*$/i.test(
        prefix,
      )
    )
      end = value
    else if (
      /(?:restored(?:\s+on)?|effective(?:\s+(?:from|on|date|as of))?|valid(?:\s+(?:from|on))?|starting(?:\s+on)?|from|begins?(?:\s+on)?|beginning(?:\s+on)?|commences?(?:\s+on)?|in(?:to)? force(?:\s+(?:from|on))?|in effect(?:\s+(?:from|on))?|as of|takes effect(?:\s+on)?|applies(?:\s+(?:from|starting|on))?|on or after|resumes?(?:\s+on)?|reverts?(?:\s+on)?|changes?(?:\s+on)?)\s*[:\-]?\s*$/i.test(
        prefix,
      )
    )
      start = value
  }
  if ((start && start > target) || (end && end < target)) return -4
  if (start && end) return 5
  if (start)
    return (
      1 +
      1 /
        (1 + Math.abs(Date.parse(target) - Date.parse(start)) / 86400000 / 180)
    )
  return end
    ? 2 +
        1 /
          (1 + Math.abs(Date.parse(end) - Date.parse(target)) / 86400000 / 180)
    : null
}
export function applicability(text, target) {
  if (!target) return 0
  let best = 0,
    inactive = false
  for (const clause of normalized(text).split(/\n+|(?<=[.!?])\s+(?!\d{4}\b)/)) {
    const score = clauseScore(clause, target)
    if (score === null) continue
    if (score < 0) inactive = true
    else if (score > best) best = score
  }
  if (best > 0) return inactive ? best - 0.5 : best
  return inactive ? -4 : 0
}
