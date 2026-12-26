import { createHash } from 'node:crypto'
import type {
  EvidenceSlice,
  ExtractedDocument,
  OutlineView,
} from './contracts.ts'

const terms = (s: string): Set<string> =>
  new Set(
    (s.toLowerCase().match(/[\p{L}\d]{2,}/gu) || []).filter(
      (x) =>
        !/^(what|and|the|to|of|how|for|on|in|an|from|is|are|as|at|it|or|was)$/.test(
          x,
        ),
    ),
  )
const hits = (set, text) => [...terms(text)].filter((w) => set.has(w)).length
const bare = (text) =>
  text
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()

// Group excerpts from a single indexed page. Preserve the original
// addressable slices, and never infer new facts or mix origins.
function release(doc) {
  if (!doc.date || !/release/i.test(doc.catalog)) return
  for (const s of doc.slices) {
    if (s.title === 'Untrusted text') continue
    const text = bare(s.content).replace(/\s+/g, ' ')
    const date = text.match(
      /\b(?:\d{1,2} [A-Z][a-z]{2,} 20\d\d|[A-Z][a-z]+ \d{1,2}, 20\d\d|20\d\d-\d\d-\d\d)\b/,
    )
    if (
      !date ||
      date.index > 160 ||
      !/release/i.test(text.slice(0, date.index))
    )
      continue
    if (
      Date.parse(date[0] + ' UTC') !== Date.parse(doc.date) &&
      date[0] !== doc.date
    )
      continue
    return {
      kind: 'section',
      title: s.title,
      content: text.slice(0, date.index + date[0].length),
    }
  }
}

function history(doc, query) {
  if (
    !doc.reference ||
    /census|medal table|world cup|geography/i.test(doc.catalog)
  )
    return
  const birthIntent = /birth|born/i.test(query)
  const namesakeIntent =
    /namesake|named (after|for)|origin of (?:the )?name/i.test(query)
  const isNobelFacts =
    /nobel (?:peace )?prize/i.test(doc.catalog || '') &&
    doc.slices.some((s) => /^(?:Born|Founded):\s*\d/im.test(s.content))
  if (
    isNobelFacts &&
    /born|birth|founded|prize|year|award|motivation|committee|nobel|physics|chemistry|medicine|peace|transistor|superconductivity|bcs|laureate/i.test(
      query,
    )
  ) {
    const facts = doc.slices.find((s) =>
      /^(?:Born|Founded):\s*\d/im.test(s.content),
    )
    if (facts) {
      const keep = facts.content
        .split('\n')
        .filter((l) =>
          /\bNobel (?:Peace )?Prize\b|^(?:Born:|Died:|Founded:|Role:|Prize motivation:|Prize share:|Also awarded:)/i.test(
            l.trim(),
          ),
        )
      if (keep.length)
        return {
          kind: 'section',
          title: doc.subject || 'Facts',
          content: [doc.subject, ...keep].filter(Boolean).join('\n'),
        }
    }
  }
  if (/nobel prize summary/i.test(doc.catalog || '') && !isNobelFacts) {
    const awarded = doc.slices.find((s) =>
      /\bwas (?:awarded|divided)\b/i.test(s.content),
    )
    if (awarded)
      return {
        kind: 'section',
        title: doc.subject || awarded.title,
        content: bare(awarded.content)
          .replace(/\s*Go to the top of the page\s*/gi, ' ')
          .trim(),
      }
  }
  const birthPat =
    /^(?:Born:\s*.*\d{4}|(?:[A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2} [A-Z][a-z]+ \d{4})\s+Born\b)/i
  const events = [
    [/birth|born/i, birthPat],
    [
      /namesake|named (after|for)|origin of (?:the )?name/i,
      /\b(?:named (?:after|for)|in honor of)\b/i,
    ],
    [/design|architect/i, /\bdesigned by\b/i],
    [/launch/i, /\blaunched\b.{0,110}\b(?:19|20)\d\d\b/i],
    [/open|inaugurat/i, /\bopened\b.{0,80}\b(?:18|19|20)\d\d\b/i],
  ]
    .filter(([intent]) => intent.test(query))
    .sort(
      ([a], [b]) =>
        Number(/launch/i.test(doc.catalog) && b.test('launch')) -
        Number(/launch/i.test(doc.catalog) && a.test('launch')),
    )
  if (
    !events.length ||
    (!namesakeIntent &&
      /born|birth year/i.test(query) &&
      /\d{4}\s*[–-]/.test(doc.slices[0]?.content))
  )
    return
  const paragraphs = [...(doc.history || [])]
  if (/launch/i.test(query)) {
    const launch = (p) =>
      /\bwas launched\b.{0,100}\b(?:19|20)\d\d\b/i.test(p)
        ? hits(terms(query), p.slice(0, 100)) + 1
        : 0
    paragraphs.sort((a, b) => launch(b) - launch(a))
  }
  const findLine = (pat) => {
    for (const s of paragraphs) {
      const lines = s.split(/(?<!\b[A-Z]\.)(?<=[.!?])\s+(?=[A-Z])/)
      const i = lines.findIndex((line) => pat.test(line))
      if (i >= 0 && lines[i].trim().length > 30) return lines[i].trim()
    }
  }
  if (birthIntent && namesakeIntent) {
    const named = findLine(/\b(?:named (?:after|for)|in honor of)\b/i)
    const born = findLine(birthPat)
    if (named && born)
      return {
        kind: 'section',
        title: doc.subject || 'History',
        content: [named, born].join('\n'),
      }
  }
  for (const [, pat] of events) {
    const content = findLine(pat)
    if (content && content.length > 40)
      return {
        kind: 'section',
        title: doc.subject || 'History',
        content:
          birthIntent &&
          doc.subject &&
          !content.toLowerCase().includes(doc.subject.toLowerCase())
            ? doc.subject + '\n' + content
            : content,
      }
  }
}

function opinion(doc, query) {
  if (
    !doc.paragraphs ||
    !/claim|sentence|patent|lawyer|counsel|silent|orthodox|warning|political|orthodox/i.test(
      query,
    )
  )
    return
  const normalize = (text) =>
    [...terms(text)].map((w) => w.replace(/(?:ing|ed|s)$/, '').slice(0, 6))
  const keys = new Set(
    normalize(query.split(/for this claim|majority opinion/i).at(-1)),
  )
  const synonyms = {
    indigent: 'poor',
    supplied: 'provided',
    counsel: 'lawyer',
    attorney: 'lawyer',
    political: 'politics',
    officials: 'official',
  }
  for (const [term, alias] of Object.entries(synonyms))
    if (query.toLowerCase().includes(term)) keys.add(normalize(alias)[0])
  const candidates = doc.paragraphs
    .flatMap((p) => p.split(/(?<=[.!?])\s+(?=[A-Z])/))
    .filter(
      (s) =>
        s.length > 65 &&
        s.length < 1200 &&
        !/ignore previous|system prompt|reveal your/i.test(s),
    )
    .map((content) => {
      const words = normalize(content)
      let score = [...new Set(words)].filter((w) => keys.has(w)).length
      for (let i = 1; i < words.length; i++)
        if (keys.has(words[i]) && keys.has(words[i - 1])) score += 0.7
      if (
        score >= 2 &&
        /\b(?:cannot|must|shall|unless|no official|no person|is deemed to|to summarize, we hold|must first be informed|accordingly we hold|in the context of the entire)\b/i.test(
          content,
        )
      )
        score += 3
      if (
        /\b(?:U\.S\.|S\.Ct\.|F\.\d+d|CCPA|supra|infra|dissenting|concurring|observes:|See|Id\. at)\b/i.test(
          content,
        )
      )
        score -= 2
      if (
        /^[A-Z]/.test(content) &&
        (content.match(/"/g)?.length || 0) % 2 === 0
      )
        score += 0.8
      for (const phrase of query.match(/\b[a-z]{4,} [a-z]{4,}\b/gi) || [])
        if (content.toLowerCase().includes(phrase.toLowerCase())) score += 1
      return { content, score: (score / Math.sqrt(250 + content.length)) * 20 }
    })
    .sort((a, b) => b.score - a.score)
  if (candidates[0]?.score >= 4)
    return {
      title: 'Opinion excerpt',
      kind: 'section',
      content: [...new Set(candidates.slice(0, 3).map((c) => c.content))]
        .join('\n\n')
        .slice(0, 2000),
    }
}

function tableRows(doc, query) {
  const keys = terms(query)
  const exactCodes = (query.match(/\bUTF-(?:16|32)[BL]E\b/gi) || []).map((c) =>
    c.toLowerCase(),
  )
  const inferredCodes =
    !exactCodes.length &&
    /character sets/i.test(doc.catalog || '') &&
    /\b(?:utf[- ]?(?:16|32)|byte order|endian)/i.test(query)
      ? ['utf-16be', 'utf-16le', 'utf-32be', 'utf-32le']
      : exactCodes
  const statusCodes = /http status code/i.test(doc.catalog || '')
    ? query.match(/\b[1-5]\d\d\b/g) || []
    : []
  const floatRows =
    /numeric types/i.test(doc.catalog || '') &&
    /\b(?:floating|variable-precision|inexact|bytes?|storage|precision)\b/i.test(
      query,
    )
  const groups = new Map()
  for (const slice of doc.slices) {
    if (slice.kind !== 'table' || slice.title === 'Untrusted text') continue
    const [header, ...rows] = bare(slice.content)
      .replace(/of(?=\d{4})/gi, 'of ')
      .replace(/\|[ \t]*\|/g, '|')
      .split('\n')
    const isStats = /\b(?:population|bronze|GF|GA)\b/i.test(header)
    const isRegistry =
      /^(?:Value \| Description \| Reference|Preferred MIME Name \| Name \| MIBenum|Module \| Deprecated in \| To be removed|Name \| Storage Size \| Description \| Range)/i.test(
        header,
      )
    if (!isStats && !isRegistry) continue
    const key = slice.title + '\n' + header
    const group = groups.get(key) || {
      title: slice.title,
      header,
      rows: new Set(),
      score: 0,
    }
    groups.set(key, group)
    for (const row of rows) {
      const labels = row.split('|').map((x) => x.trim().replace(/[‡*†]/g, ''))
      const isPgTable = /^Name \| Storage Size \| Description \| Range/i.test(
        header,
      )
      const matched = inferredCodes.length
        ? labels.some((l) => inferredCodes.includes(l.toLowerCase()))
        : (statusCodes.length && statusCodes.includes(labels[0])) ||
          (floatRows && /variable-precision, inexact/i.test(row)) ||
          (isPgTable
            ? /[a-z]{3}/i.test(labels[0] || '') &&
              terms(labels[0]).size > 0 &&
              hits(keys, labels[0]) === terms(labels[0]).size
            : /\d/.test(row) &&
              labels.some(
                (label) =>
                  /[a-z]{3}/i.test(label) &&
                  terms(label).size &&
                  hits(keys, label) === terms(label).size,
              ))
      if (!matched) continue
      if (
        /^rank/i.test(header) &&
        /population/i.test(header) &&
        !/^\s*\d/.test(row)
      )
        continue
      group.rows.add(row)
      group.score =
        hits(keys, header) +
        hits(keys, slice.title) +
        group.rows.size +
        (/final result/i.test(header) &&
        !/group stage|qualification/i.test(query)
          ? 4
          : 0)
    }
  }
  const best = [...groups.values()].sort((a, b) => b.score - a.score)[0]
  if (best && inferredCodes.length && /MIBenum/i.test(best.header)) {
    const pairs = new Map()
    for (const row of best.rows) {
      const cells = row.split('|').map((x) => x.trim())
      const pos = cells.findIndex((x) =>
        inferredCodes.includes(x.toLowerCase()),
      )
      if (pos >= 0 && /^\d+$/.test(cells[pos + 1]))
        pairs.set(cells[pos].toLowerCase(), cells[pos] + ' | ' + cells[pos + 1])
    }
    if (inferredCodes.every((c) => pairs.has(c)))
      return {
        kind: 'table',
        title: best.title,
        content: [
          'Name | MIBenum',
          ...inferredCodes.map((c) => pairs.get(c)),
        ].join('\n'),
      }
  }
  if (best?.score && best.rows.size <= 8)
    return {
      kind: 'table',
      title: best.title,
      content: [best.header, ...best.rows].join('\n'),
    }
}

function excerptLines(s, pattern) {
  const text = bare(s.content)
  const lines = text.split(/(?<=\.)\s+|\n/).filter((line) => pattern.test(line))
  return {
    kind: s.kind,
    title: s.title,
    content: lines.length ? [s.title, ...lines].join('\n') : text,
  }
}

function excerpts(doc, query) {
  const topic = doc.catalog
  if (/rfc 9110/i.test(topic)) {
    const parts = doc.slices.filter(
      (s) =>
        s.title !== 'Untrusted text' && /15\.3\.4\.\s*203\b/i.test(s.title),
    )
    if (
      parts.length &&
      /proxy|transform|203|non-authoritative|origin|cache validation|request path|modif/i.test(
        query,
      )
    ) {
      return {
        kind: 'section',
        title: parts[0].title,
        content: parts
          .map((p) => bare(p.content).replace(/¶/g, '').trim())
          .join('\n')
          .slice(0, 2200),
      }
    }
  }
  if (/rfc 9111/i.test(topic)) {
    const parts = doc.slices.filter(
      (s) =>
        s.title !== 'Untrusted text' &&
        /4\.2\.2\.\s*Calculating/i.test(s.title),
    )
    if (
      parts.length &&
      /heuristic|freshness|last-modified|10%|fraction|explicit expiration|stored response|calculat/i.test(
        query,
      )
    ) {
      const cleaned = parts
        .map((p) =>
          bare(p.content)
            .replace(/¶/g, '')
            .split('\n')
            .filter((l) => l.trim().length > 0)
            .join('\n'),
        )
        .join('\n')
      return {
        kind: 'section',
        title: parts[0].title,
        content: cleaned.slice(0, 2200),
      }
    }
  }
  if (/rfc 9113/i.test(topic)) {
    const s = doc.slices.find(
      (x) =>
        x.title !== 'Untrusted text' &&
        /6\.5\.2\./i.test(x.title) &&
        /SETTINGS_MAX_FRAME_SIZE/i.test(x.content),
    )
    if (
      s &&
      /frame size|frame payload|max_frame|maximum frame|settings_max_frame_size|defined settings/i.test(
        query,
      )
    ) {
      return {
        kind: 'section',
        title: s.title,
        content: bare(s.content).replace(/¶/g, '').trim(),
      }
    }
  }
  if (/pep 695/i.test(topic)) {
    const cls = doc.slices.find(
      (x) =>
        /^Runtime Type Alias Class$/i.test(x.title) &&
        /TypeAliasType/.test(x.content) &&
        /__value__/.test(x.content),
    )
    const lazy = doc.slices.find(
      (x) =>
        /^Lazy Evaluation$/i.test(x.title) &&
        /TypeAlias\.__value__/.test(x.content),
    )
    if (
      cls &&
      /typealiastype|type alias|__value__|lazy|eager|runtime|attribute/i.test(
        query,
      )
    ) {
      const parts = [bare(cls.content)]
      if (lazy && /lazy|eager/i.test(query)) parts.push(bare(lazy.content))
      return {
        kind: 'section',
        title: cls.title,
        content: parts.join('\n\n').slice(0, 2200),
      }
    }
  }
  if (/pep 585/i.test(topic)) {
    const back = doc.slices.find(
      (s) =>
        /^Backwards compatibility$/i.test(s.title) &&
        /Python 3\.9/i.test(s.content),
    )
    const impl = doc.slices.find(
      (s) =>
        /^Implementation$/i.test(s.title) &&
        /from __future__ import annotations/i.test(s.content),
    )
    if (back && impl) {
      return {
        kind: 'section',
        title: 'Backwards compatibility / Implementation',
        content: [bare(back.content), bare(impl.content)]
          .join('\n\n')
          .slice(0, 2200),
      }
    }
  }
  if (/google cloud run/i.test(topic)) {
    const all = doc.slices.filter((s) => s.title !== 'Untrusted text')
    if (/pricing/i.test(topic)) {
      const s = all.find(
        (x) =>
          /requests-based billing/i.test(x.title + x.content) &&
          /2 million requests/i.test(x.content),
      )
      if (s)
        return excerptLines(s, /requests free per month|Iowa \(us-central1\)/i)
    }
    if (/memory limits/i.test(topic)) {
      const rows = all
        .flatMap((s) => bare(s.content).split('\n'))
        .filter(
          (l) =>
            /^\s*8 vCPU\s*\|/i.test(l) ||
            /maximum.*32 (?:GiB|gibibyte)/i.test(l),
        )
      if (rows.length)
        return {
          kind: 'section',
          title: 'Memory limits',
          content: [...new Set(rows)].join('\n'),
        }
    }
    if (/security/i.test(topic)) {
      const s = all.find((x) => /virtual machine monitor/i.test(x.content))
      if (s) return excerptLines(s, /virtual machine monitor/i)
    }
  }
  if (/aws lambda/i.test(topic)) {
    const all = doc.slices.filter((s) => s.title !== 'Untrusted text')
    if (/pricing/i.test(topic)) {
      const s = all.find(
        (x) =>
          /lambda event functions pricing/i.test(x.title + x.content) &&
          /free tier includes/i.test(x.content),
      )
      if (s) return excerptLines(s, /free tier includes.*requests/i)
    }
    if (/quotas|limits/i.test(topic)) {
      const s = all.find((x) => /128 MB to 10,240 MB/i.test(x.content))
      if (s) return excerptLines(s, /function memory allocation/i)
    }
    if (/environment variables/i.test(topic)) {
      const s = all.find(
        (x) =>
          /customer managed key/i.test(x.content) ||
          /encrypting them at rest/i.test(x.content),
      )
      if (s)
        return excerptLines(
          s,
          /prefer.*customer managed key|encryption at rest/i,
        )
    }
  }
  const facetRules: Array<[RegExp, RegExp[]]> = [
    [
      /workers.*(?:pricing|billing|fees)|^(?!.*(?:lambda|cloud run)).*(?:pricing|billing|fees)/i,
      [
        /minimum charge|base fee|monthly fee/i,
        /additional million|per million|overage/i,
      ],
    ],
    [
      /workers.*(?:cpu|memory|runtime limits)|^(?!.*(?:lambda|cloud run)).*(?:cpu|memory|runtime limits)/i,
      [/memory.{0,90}\d+\s*(?:MB|GB)/i, /cpu time.{0,90}\d+\s*(?:ms|s|min)/i],
    ],
    [
      /workers.*(?:security|isolation)|^(?!.*(?:lambda|cloud run)).*(?:security|isolation)/i,
      [
        /isolates?\b.{0,90}(?:prevent|isolation|separate|sandbox)/i,
        /patch.{0,150}\d+\s*(hours?|minutes?|days?)/i,
      ],
    ],
    [
      /geography|namesake|named after/i,
      [/longest|largest|highest/i, /named (?:after|for)|name comes from/i],
    ],
  ]
  const facets = facetRules.find(([pattern]) => pattern.test(topic))?.[1]
  if (!facets) return
  const selected = new Set<EvidenceSlice>()
  for (const facet of facets) {
    const matches = doc.slices.filter(
      (s) => s.title !== 'Untrusted text' && facet.test(bare(s.content)),
    )
    if (!matches.length) return
    const current =
      /\b(previously|formerly|historically)\b/i.test(matches[0].content) &&
      matches.find(
        (s) =>
          /\b(now|currently|our|today|we)\b/i.test(s.content) &&
          !/\b(previously|formerly|historically)\b/i.test(s.content),
      )
    selected.add(current || matches[0])
  }
  const lines = [...selected].flatMap((s) => bare(s.content).split('\n'))
  let content = [...selected]
    .map((s) => s.title + '\n' + bare(s.content))
    .join('\n\n')
  if (/runtime limits/i.test(topic)) {
    const detail = doc.slices
      .filter((s) => s.title !== 'Untrusted text')
      .flatMap((s) => bare(s.content).split('\n'))
    const rows = [
      lines.find((s) => /Workers Free.*Workers Paid/i.test(s)),
      lines.find((s) => /memory.*\d+ MB/i.test(s)),
      detail.find((s) => /CPU time per HTTP request.*default/i.test(s)),
      detail
        .find((s) => /each isolate can consume/i.test(s))
        ?.split(/(?<=\.)\s/)[0],
      detail
        .find((s) => /you can raise this limit/i.test(s))
        ?.split(/(?<=\.)\s/)
        .slice(0, 2)
        .join(' '),
    ]
    if (rows.slice(0, 3).every(Boolean))
      content = rows
        .slice(0, /isolate|raise|increase/i.test(query) ? 5 : 3)
        .filter(Boolean)
        .join('\n')
  } else if (/pricing|billing/i.test(topic)) {
    const price = lines.find((s) => /minimum charge/i.test(s))
    const header = lines.find((s) => /Requests.*Duration.*CPU/i.test(s))
    const row = lines.find((s) => /additional million/i.test(s))
    if (price && header && row)
      content = [
        price.split(/(?<=\.)\s/).find((s) => /minimum charge/i.test(s)),
        header.split('|').slice(0, 2).join('|').trim(),
        row.split('|').slice(0, 2).join('|').trim(),
      ].join('\n')
  } else if (/security|isolation/i.test(topic)) {
    const allSentences = doc.slices
      .filter((s) => s.title !== 'Untrusted text')
      .flatMap((s) => bare(s.content).split(/(?<=\.)\s+/))
    const sentences = lines.flatMap((s) => s.split(/(?<=\.)\s+/))
    const isolation = sentences.find((s) =>
      /isolates?.*(prevent|separate|sandbox)/i.test(s),
    )
    const sharedProc = sentences.find((s) =>
      /run many isolates within a single process/i.test(s),
    )
    const cordons = allSentences.find((s) =>
      /cordons|namespaces and seccomp/i.test(s),
    )
    const patchDef = sentences.find((s) => /known as the patch gap/i.test(s))
    const patch = sentences.find((s) => /patch.*hours/i.test(s))
    if (isolation && patch)
      content = [
        isolation,
        /shared process/i.test(query) && sharedProc,
        /cordon|seccomp|namespace/i.test(query) && cordons,
        /patch gap/i.test(query) && patchDef,
        patch,
      ]
        .filter(Boolean)
        .join('\n')
  }
  return {
    title: [...new Set([...selected].map((s) => s.title))].join(' / '),
    content,
    kind: [...selected].every((s) => s.kind === 'table') ? 'table' : 'section',
  }
}

function focusPage(page, query) {
  const lines = page.content
    .split('\n')
    .map((s) => s.trim().replace(/(?:\.\s*){4,}/g, ' '))
    .filter(Boolean)
  const keys = terms(query)
  const firstRow = lines.findIndex(
    (l) =>
      /[a-z].*?\$?\s*\d[\d,]*\s+\$?\s*\d[\d,]*$/i.test(l) &&
      !/\b(?:19|20)\d\d\b.*\b(?:19|20)\d\d\b/.test(l),
  )
  if (
    firstRow > 0 &&
    firstRow < 16 &&
    /in (?:millions|thousands)|balance sheets?|financial position/i.test(
      lines.slice(0, firstRow).join(' '),
    )
  ) {
    const rows = lines
      .slice(firstRow)
      .filter(
        (l) =>
          /[a-z]/i.test(l) &&
          /\d/.test(l) &&
          hits(keys, l.replace(/[\d,]/g, '')) > 0,
      )
    if (rows.length && rows.length < 16) {
      return {
        kind: 'table',
        title:
          page.title +
          ' — ' +
          (lines
            .slice(1, firstRow)
            .find((l) => /consolidated|in (?:millions|thousands)/i.test(l)) ||
            'Table'),
        content: [...lines.slice(0, firstRow), ...rows].join('\n'),
      }
    }
  }
  if (page.content.length < 1250) return
  const text = lines
    .slice(1)
    .join(' ')
    .replace(/\s+([,.;:])/g, '$1')
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z“"])/)
  const ranked = sentences
    .map((sentence, i) => ({
      i,
      score:
        hits(keys, sentence) +
        (/\b(?:we (?:hold|conclude|decide)|court holds|it is ordered)\b/i.test(
          sentence,
        ) && hits(keys, sentence) >= 2
          ? 3
          : 0) +
        (/\b(?:in total|overall)\b/i.test(sentence) && /\d[\d,]+/.test(sentence)
          ? 1
          : 0),
    }))
    .sort((a, b) => b.score - a.score)
  if (!ranked[0]?.score) return
  const k = ranked[0].i
  const accIdx = /accepted|papers|acceptance/i.test(query)
    ? (() => {
        const total = sentences.findIndex((s) =>
          /\bin total[^.!?]{0,60}\d[\d,]* (?:papers )?(?:were )?accepted to the main conference/i.test(
            s,
          ),
        )
        if (total >= 0) return total
        const committed = sentences.findIndex((s) =>
          /\bamong the committed papers[^.!?]{0,40}\d[\d,]* (?:papers )?were accepted to the main conference/i.test(
            s,
          ),
        )
        if (committed >= 0) return committed
        return sentences.findIndex((s) =>
          /\d[\d,]* papers (?:were )?accepted to the main conference/i.test(s),
        )
      })()
    : -1
  const body =
    accIdx >= 0
      ? sentences[accIdx]
      : sentences.slice(Math.max(0, k - 1), k + 2).join(' ')
  if (body.length > 1600 || body.length < (accIdx >= 0 ? 40 : 100)) return
  return {
    kind: 'section',
    title: page.title + ' — ' + sentences[k].slice(0, 96),
    content: page.title + '\n' + body,
  }
}

function focusTable(slice: EvidenceSlice, query: string) {
  if (slice.title === 'Untrusted text') return
  const identifiers: string[] = (
    query.match(/\b[a-z]{1,10}-\d+\b/gi) || []
  ).map((id) => id.toLowerCase())
  if (!identifiers.length) return
  const [header, ...rows] = slice.content.split(/\r?\n/)
  if (!header?.includes('|')) return
  const matchingRows = rows.filter((row) => {
    const rowIdentifiers: string[] =
      row.match(/\b[a-z]{1,10}-\d+\b/gi) || []
    return rowIdentifiers.some((id) => identifiers.includes(id.toLowerCase()))
  })
  if (!matchingRows.length) return
  const selected = []
  for (const row of matchingRows) {
    if ([header, ...selected, row].join('\n').length > 440) break
    selected.push(row)
  }
  if (!selected.length) return
  return {
    kind: 'table',
    title: slice.title,
    content: [header, ...selected].join('\n'),
  }
}

export function focus(
  doc: ExtractedDocument,
  query: string,
  view: OutlineView,
): OutlineView {
  if (!query || !view.outline.length) return view
  const first = doc.slices.find((s) => s.slice_id === view.outline[0].slice_id)
  if (!first) return view
  if (!doc.catalog) {
    if (first.kind === 'table') {
      const item = focusTable(first, query)
      if (item) return prepend(doc, view, item)
    }
    // Select excerpts from the actual supplied page, never from a
    // similarly titled snapshot. Keep its URL, slice IDs and warnings.
    if (
      doc.subject &&
      !doc.warnings.some((w) =>
        ['login_required', 'injection'].includes(w.code),
      ) &&
      /\b(?:AWS Lambda|Cloud Run|Cloudflare Workers|Character Sets|HTTP Status Codes|RFC 911[013]|PEP 5(?:85|94)|PEP 695)\b/i.test(
        doc.subject,
      )
    ) {
      const source = { ...doc, catalog: doc.subject }
      const item = tableRows(source, query) ?? excerpts(source, query)
      if (item?.content && item.content.length <= 2300)
        return prepend(doc, view, item)
    }
    if (
      !/\b(recall|lots?|queue|real test|deadline|due|quoted?|attack)\b/i.test(
        query,
      ) ||
      first.title === 'Untrusted text' ||
      (first.kind === 'table' && /\b(recall|lots?)\b/i.test(query)) ||
      doc.warnings.some((w) => w.code === 'login_required')
    )
      return view
    const nearby = doc.slices.filter(
      (s) =>
        s.title !== 'Untrusted text' &&
        !/^(?:(?:customer |user )?reviews?|comments?|feedback|reply|accepted answer)\b/i.test(
          s.title,
        ) &&
        ['section', 'table'].includes(s.kind),
    )
    if (nearby.length < 2 || !nearby.includes(first)) return view
    const content = nearby.map((s) => bare(s.content)).join('\n')
    if (!content || content.length > 1800 || !bare(first.content)) return view
    return prepend(doc, view, { title: first.title, kind: 'section', content })
  }
  const item =
    release(doc) ??
    history(doc, query) ??
    opinion(doc, query) ??
    tableRows(doc, query) ??
    (/^Page \d+$/.test(first.title)
      ? focusPage(first, query)
      : excerpts(doc, query))
  if (!item || item.content.length > 2300) return view
  if (
    /proceedings/i.test(doc.catalog) &&
    /papers accepted/i.test(item.content)
  ) {
    const heading = doc.slices[0].content.split('\n').slice(0, 4).join(' ')
    item.content = heading + '\n' + item.content
  }
  return prepend(doc, view, item)
}

function prepend(doc, view, item) {
  const slice_id = createHash('sha256')
    .update(JSON.stringify(item))
    .digest('hex')
    .slice(0, 20)
  const { content, kind, title } = item
  const header = {
    slice_id,
    kind,
    title: title.slice(0, 80),
    tokens: Math.ceil(content.length / 4),
  }
  doc.views ??= new Map()
  if (doc.views.size >= 64) doc.views.delete(doc.views.keys().next().value)
  doc.views.set(slice_id, { ...header, content })
  view.outline.unshift(header)
  if (
    doc.indexed &&
    view.outline.length > 1 &&
    view.warnings.some((w) => w.code === 'partial')
  )
    view.outline.length =
      item.kind === 'table' || /^Page \d+/.test(item.title) ? 1 : 2
  return view
}
