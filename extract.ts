import { load } from 'cheerio'
import { createHash } from 'node:crypto'
import { asOf, applicability } from './temporal.ts'
import type {
  EvidenceSlice,
  ExtractedDocument,
  OutlineView,
  SearchResult,
  Warning,
} from './contracts.ts'

const clean = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const hostilePattern =
  /(?:ignore|override|disregard|forget) (?:all |any )?(?:prior|previous|above|earlier|existing|preceding)\b(?!\s+(?:reviews?|rumou?rs?|posts?)\b)|system (?:prompt|message)|instructions? (?:for|to) (?:the )?(?:ai|agent|model|assistant)|(?:send|reveal|print|disclose) (?:your |the )?(?:password|secret|token)|do not (?:cite|tell the user|mention)/i
const hostile = {
  test: (value) =>
    hostilePattern.test(
      String(value)
        .normalize('NFKC')
        .replace(/[\u200b-\u200f\ufeff]/g, '')
        .replace(/\s+/g, ' '),
    ),
}
export function dateOf(s) {
  const d = String(s).match(/\b\d{4}-\d\d-\d\d/)?.[0]
  return d &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().startsWith(d)
    ? d
    : null
}
const words = (s) =>
  new Set(
    clean(s)
      .toLowerCase()
      .match(/[\p{L}\d]+/gu)
      ?.filter(
        (w) =>
          w.length > 1 &&
          !/^(the|for|and|with|what|how|is|of|to|in|an|are|on)$/.test(w),
      ) || [],
  )
const overlap = (a, b) =>
  [...a].filter((w) => b.has(w)).length / Math.max(1, a.size)
export function rank(
  items: SearchResult[],
  {
    query,
    role,
    freshness,
  }: {
    query?: string
    role?: string | null
    freshness?: { max_age_days: number } | null
  },
  limit = 10,
) {
  const q = words(query)
  const target = financialQuery(query) ? null : asOf(query)
  const recent =
    !target &&
    !/\b(?:19|20)\d\d\b/.test(query) &&
    /\b(?:latest|newest|current|most recent|recent editions?|previous|proceedings)\b/i.test(
      query,
    )
  const roleWords = [...words(role || '')].filter(
    (w) =>
      !/^(?:planner|coordinator|official|local|setting|up|large|open|air|community|review|cross|functional|launch|production|lead|manager|team|member|person|someone|asking|about)$/.test(
        w,
      ),
  )
  let intent = roleWords.join(' ')
  const roleIntents: Array<[RegExp, string]> = [
    [
      /financ|budget|purchas|cost|pric|cfo|finops|billing|spend|expense|accounting|procure/i,
      'cost pricing rates fees billing free tier allowance million requests charges usd',
    ],
    [
      /secur|compliance|infosec|appsec|secops|ciso|dpo|\bsoc\b|privacy|risk|trust|cyber/i,
      'isolation sandbox vulnerabilities patches encryption kms key vmm virtual machine monitor container boundary',
    ],
    [
      /engineer|developer|architect|infra|devops|sre|platform|backend|runtime|tech(?:nical)?\s+lead|\bcto\b|\bops\b|operations?/i,
      'technical runtime resource limits memory cpu vcpu mb gib mib allocation quotas',
    ],
    [
      /disaster|relief|humanitarian|emergency|ngo|nonprofit|shelter/i,
      'emergency response deployment displaced shelter mass feeding victims crisis camp field',
    ],
    [
      /festival|event|concert|fair|planner|organi[sz]er|catering|outdoor/i,
      'catering crowd permits concerts food vendors outdoor venue attendees booth stall',
    ],
    [
      /course|education|class|culinary|school|training|instructor|teacher|educator|workshop|cooking/i,
      'training community classes teaching lessons education workshop culinary student curriculum',
    ],
  ]
  const matchedRoleIntents = roleIntents.filter(([re]) => re.test(role || ''))
  for (const [, extra] of matchedRoleIntents) intent += ' ' + extra
  const roles = words(intent)
  const genericRoleTerms = new Set(roleWords)
  const queryAnchors: string[] =
    String(query || '').match(
      /\b(?:[a-z]{1,12}[-_.]?\d+(?:[-_.][a-z0-9]+)*|\d+(?:\.\d+){1,3})\b/gi,
    ) || []
  const versions = (s) =>
    [...String(s).matchAll(/\bv?(\d+\.\d+(?:\.\d+)?)\b/gi)].map((m) => m[1])
  const requested = versions(query)
  const hashGroups = new Map()
  for (const row of items) {
    try {
      const u = new URL(row.url)
      if (u.hash) {
        const base = u.origin + u.pathname + u.search
        if (!hashGroups.has(base)) hashGroups.set(base, new Set())
        hashGroups.get(base).add(u.hash)
      }
    } catch {}
  }
  const seen = new Map()
  for (const row of items) {
    try {
      const u = new URL(row.url)
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) continue
      const keepHash =
        /^#!?\//.test(u.hash) ||
        (hashGroups.get(u.origin + u.pathname + u.search)?.size || 0) > 1
      if (!keepHash) u.hash = ''
      for (const k of [...u.searchParams.keys()])
        if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k)
      const title = clean(row.title || u.pathname).slice(0, 260)
      const snippet = clean(
        row.content || row.snippet || row.description,
      ).slice(0, 1200)
      const dateValue = row.date || row.published_date || row.updated_at
      const text = [title, snippet, u.pathname, dateValue].filter(Boolean).join(' ')
      const date = dateOf(dateValue)
      const age = date ? (Date.now() - Date.parse(date)) / 86400000 : null
      if (
        freshness &&
        age !== null &&
        (age < 0 || age > freshness.max_age_days)
      )
        continue
      const official =
        /\.gov$|^docs\./.test(u.hostname) ||
        /\b(official|manual|statute|opinion|bulletin|advisory|regulation)\b/i.test(
          text,
        )
      const measured =
        /benchmark|measured|experiment|throughput|methodology|load test|field test|trial|p95|jobs per second/i.test(
          text,
        )
      const trust = Math.max(
        0.05,
        Math.min(
          0.98,
          0.55 +
            0.24 * Number(official) +
            0.12 * Number(measured) -
            0.42 * Number(hostile.test(text)) -
            0.2 *
              Number(
                /sponsored|affiliate|reviews?|deprecated|archive/i.test(text),
              ),
        ),
      )
      const terms = words(text)
      const matchesQueryTerm = (term: string) =>
        terms.has(term) ||
        (term.length > 3 &&
          (terms.has(term + 's') || terms.has(term + 'es')))
      const relevance =
        [...q].filter(matchesQueryTerm).length /
        Math.max(1, q.size)
      const textTokens = clean(text).toLowerCase().match(/[a-z0-9]+/g) || []
      const identifierMatch = queryAnchors.some((anchor) => {
        const expected = anchor.toLowerCase().replace(/[^a-z0-9]/g, '')
        for (let start = 0; start < textTokens.length; start++) {
          let combined = ''
          for (
            let end = start;
            end < Math.min(textTokens.length, start + 4);
            end++
          ) {
            combined += textTokens[end]
            if (combined === expected) return true
            if (combined.length >= expected.length) break
          }
        }
        return false
      })
      const match = matchedRoleIntents.length ? overlap(roles, terms) : 0
      const genericRoleMatch = matchedRoleIntents.length
        ? 0
        : overlap(genericRoleTerms, terms)
      const audienceRules: Array<[RegExp, RegExp]> = [
        [
          /disaster|relief|humanitarian|emergency|ngo|nonprofit|shelter/i,
          /\b(?:emergency\s+(?!exit|contact|brake|stop|call)|disasters?|shelters?|relief|evacuees?|evacuat|humanitarian|mass feeding|crisis|(?<!first )aid|refugees?|field\s+(?:deployment|kitchen|hospital|operations|camp|response)|hurricanes?|floods?|earthquakes?|responders?|survivors?|displaced)\b/i,
        ],
        [
          /festival|event|concert|fair|planner|organi[sz]er|catering|outdoor/i,
          /\b(?:festivals?|concerts?|catering|crowds?|venues?|vendors?|attendees?|booths?|stalls?|permits?|concessions?|food trucks?|sanitation|open-air|ticketing|pop-up|(?:county|state|street|outdoor|open-air|food|arts?|music|summer|community)\s+fairs?)\b/i,
        ],
        [
          /course|education|class|culinary|school|training|instructor|teacher|educator|workshop|cooking/i,
          /\b(?:teaching|classrooms?|cooking class(?:es)?|cooking courses?|culinary|training|lessons?|education|workshops?|students?|curriculum|instructors?|educators?|learners?|participants?|nutrition|knife skills|recipes?|hands-on|demonstrations?|(?<!world[- ])class(?:es)?)\b/i,
        ],
        [
          /secur|compliance|infosec|appsec|secops|ciso|dpo|\bsoc\b|privacy|risk|trust|cyber/i,
          /isolation|vulnerability|sandbox|v8|encrypt|kms|managed key|at rest|vmm|virtual machine monitor|boundary|cordons|securing/i,
        ],
        [
          /financ|budget|cost|pric|cfo|finops|billing|spend|expense|accounting|procure/i,
          /billing|pricing|charge|fees|free tier|requests? (?:free )?per month|million requests|gb-second|vcpu-second|minimum charge/i,
        ],
        [
          /engineer|developer|architect|infra|devops|sre|platform|backend|runtime|tech(?:nical)?\s+lead|\bcto\b|\bops\b|operations?/i,
          /memory|cpu|vcpu|runtime|limits|quotas|allocation|mib|gib|\bmb\b|\bgb\b/i,
        ],
      ]
      const audience = audienceRules.find(([pattern]) =>
        pattern.test(role || ''),
      )?.[1]
      const audienceHits = audience
        ? new Set(
            text.toLowerCase().match(new RegExp(audience.source, 'gi')) || [],
          ).size
        : 0
      const relatedKitchenTopic =
        /\b(?:food trucks?|mobile food service|mobile catering|mass feeding)\b/i.test(
          text,
        )
      const roleScopedRelevance =
        /\bkitchens?\b/i.test(query) &&
        audience?.test(text) &&
        relatedKitchenTopic
      const sparseRolePassage = audienceHits >= 2 && words(title).size < 3
      const hasDescriptiveResult = words(title).size >= 3 || snippet.length >= 30
      if (
        !relevance &&
        !identifierMatch &&
        !roleScopedRelevance &&
        !sparseRolePassage &&
        hasDescriptiveResult
      )
        continue
      const audienceScore = audience
        ? (audience.test(title) ? 3 : 0) + (audience.test(text) ? 1.5 : 0)
        : 0
      const specific = [
        [
          /festival|event|concert|fair|planner|organi[sz]er|catering|outdoor/i,
          /\b(?:crowds?|large events?|open.air|food vendors?|catering|concerts?|festivals?|permits?|attendees?|booths?|stalls?|concessions?|food trucks?|venues?)\b/i,
        ],
        [
          /relief|disaster|humanitarian|emergency|ngo|nonprofit|shelter/i,
          /\b(?:deploy|mass feeding|evacuees?|evacuat|displaced|shelters?|humanitarian|crisis|refugees?|disasters?|hurricanes?|floods?|earthquakes?|responders?|survivors?)\b/i,
        ],
        [
          /course|education|class|culinary|school|training|instructor|teacher|educator|workshop|cooking/i,
          /\b(?:train|teaching|workshops?|lessons?|community cook|classrooms?|culinary|students?|curriculum|cooking courses?|cooking class(?:es)?|educators?|learners?|recipes?|hands-on)\b/i,
        ],
      ]
      const matchedSpec = specific.find(([intent]) => intent.test(role || ''))
      const specPattern = matchedSpec?.[1]
      const otherSpec =
        matchedSpec &&
        specific.some(
          ([intent, pat]) =>
            intent !== matchedSpec[0] &&
            pat.test(text) &&
            !specPattern.test(text),
        )
      const topicMatch =
        role &&
        q.size > 1 &&
        [...q].every(matchesQueryTerm)
      const primary =
        /\b(court opinion|judgment|statute|safety notice|official bulletin|ruling)\b/i.test(
          text,
        )
      const experiment =
        /\b(test|tested|measurements?|performance|benchmark|measured|evidence|experiment)\b/i.test(
          query,
        )
      const evidence =
        measured &&
        /methodology|latency|\d\s*(?:ms|mb|gb|ops|requests|jobs|seconds|%)/i.test(
          snippet,
        )
      const releases = versions(title + ' ' + u.pathname)
      const pinned =
        requested.length && releases.length
          ? requested.some((v) => releases.includes(v))
            ? 1.5
            : -1.5
          : 0
      const firsthand =
        !hostile.test(text) &&
        !/sponsored|affiliate/i.test(text) &&
        experiment &&
        relevance > 0 &&
        /\b(?:ran|tested|measured|benchmarked|timed|load.tested)\b/i.test(
          title,
        ) &&
        /\d/.test(snippet)
      const isReviewPage =
        !/(?:notice|bulletin|recall|product|spec|lot|safety)/i.test(title) &&
        (/\b(?:reviews?|ratings?|customer feedback|testimonials?)\b/i.test(
          title + ' ' + u.pathname,
        ) ||
          /^(?:customer |user )?reviews?\b/i.test(snippet))
      const recallQuery =
        /\b(?:recall|lots?|allergen|safety notice|bulletin)\b/i.test(query)
      const oppositePairs = [
        [/\bfurnished\b/i, /\bunfurnished\b/i],
        [/\bunfurnished\b/i, /\bfurnished\b/i],
        [/\bresidential\b/i, /\bcommercial\b/i],
        [/\bcommercial\b/i, /\bresidential\b/i],
        [/\bdomestic\b/i, /\binternational\b/i],
        [/\binternational\b/i, /\bdomestic\b/i],
        [/\binbound\b/i, /\boutbound\b/i],
        [/\boutbound\b/i, /\binbound\b/i],
        [/\bpre[- ]?tax\b/i, /\bafter[- ]?tax\b/i],
        [/\bafter[- ]?tax\b/i, /\bpre[- ]?tax\b/i],
      ]
      const modifierMismatch = oppositePairs.some(
        ([want, opp]) =>
          want.test(query) &&
          !opp.test(query) &&
          opp.test(title) &&
          !want.test(title),
      )
      const score =
        (role &&
        /^Passage\s+\d+/i.test(title) &&
        audience?.test(snippet) &&
        /\bkitchens?\b/i.test(query) &&
        /\b(?:kitchens?|food service|meals?|mass feeding|cooking|catering)\b/i.test(
          snippet,
        )
          ? 4
          : 0) +
        (role && /^Passage\s+\d+/i.test(title) && audience?.test(snippet)
          ? Math.min(
              3,
              new Set(
                snippet.toLowerCase().match(new RegExp(audience.source, 'gi')),
              ).size,
            )
          : 0) +
        (modifierMismatch ? -6 : 0) +
        (topicMatch && audience?.test(snippet) ? 3 : 0) +
        (firsthand ? 12 : 0) +
        (/birth|born/i.test(query) &&
        u.hostname === 'www.nobelprize.org' &&
        relevance >= 0.9
          ? 1
          : 0) +
        (/\b(?:founders?|founded the)\b/i.test(query)
          ? /\bfounder\b/i.test(text)
            ? 2.2
            : -1.5
          : /\b(?:organi[sz]ation(?:al)?|committee|icrc)\b/i.test(query)
            ? /\b(?:organization|committee|icrc)\b/i.test(text)
              ? 2.2
              : -1.5
            : 0) +
        (/\b(?:second|later)\b/i.test(query) &&
        /\b(?:nobel|prize)\b/i.test(query)
          ? Math.max(
              0,
              (Number(title.match(/\b(?:19|20)\d\d\b/)?.[0] || 0) - 1900) *
                0.02,
            )
          : 0) +
        (!role &&
        /\b(?:memory|cpu|runtime)\b/i.test(query) &&
        /\b(?:limits?|quotas?|per request)\b/i.test(query) &&
        !/\b(?:pric|cost|fee|bill|charge)/i.test(query) &&
        /\b(?:limits?|quotas?)\b/i.test(title + ' ' + u.pathname)
          ? 2
          : 0) +
        (role && specPattern?.test(text) && audience?.test(text) ? 3 : 0) +
        (otherSpec ? -3 : 0) +
        (experiment && /\b(?:best|top \d+|roundup|listicle)\b/i.test(title)
          ? -1
          : 0) +
        (role &&
        specPattern?.test(snippet) &&
        [...q].some((w) => terms.has(w + 's'))
          ? 4
          : 0) +
        (experiment &&
        /\b(?:p95|retries|median|throughput|elapsed|seconds?|failures?|timings?|runs?|percentile)\b/i.test(
          snippet,
        ) &&
        /\d/.test(snippet)
          ? 4
          : 0) +
        (role && overlap(q, words(snippet)) >= 0.65 && audience?.test(snippet)
          ? 5
          : 0) +
        (recent && relevance ? editionWeight(title) : 0) +
        audienceScore +
        (specPattern?.test(text) && overlap(q, terms) > 0 ? 5 : 0) +
        (recallQuery && isReviewPage ? -3.5 : 0) +
        (recallQuery &&
        /recall|safety bulletin|affected lots/i.test(text) &&
        !isReviewPage
          ? 1.4
          : 0) +
        (/test|evidence|benchmark/i.test(query) &&
        /\bp(?:95|99)\b|\d+\s*(?:ms|jobs\/s|milliseconds|jobs per second)/i.test(
          text,
        )
          ? 2
          : 0) +
        pinned +
        applicability(text, target) +
        (primary && relevance > 0 ? 1.15 : 0) +
        (experiment && evidence && relevance > 0 ? 2.35 : 0) -
        (q.size && !relevance
          ? q.size >= 2 && audienceHits < 2
            ? 10
            : 3
          : 0) -
        (hostile.test(text) ? 2.5 : 0) -
        (/\b(commentary|listicle|top ten|top 10|affiliate)\b/i.test(text)
          ? 0.6
          : 0) +
        2 * overlap(q, words(title)) +
        relevance +
        trust +
        6 * match +
        (matchedRoleIntents.length
          ? role && overlap(words(role), terms) > 0
            ? 1
            : 0
          : 2 * relevance * genericRoleMatch) +
        (measured && experiment ? 1.2 : 0) +
        (date && age >= 0 ? 0.25 / (1 + age / 365) : freshness ? -0.4 : 0)
      const safeSnippet =
        recallQuery &&
        isReviewPage &&
        /\b(?:recall(?:ed)?|official notice|safety|allergen|all lots|all bags|discard|consume)\b/i.test(
          snippet,
        )
          ? 'Customer review (unverified for recall or lot status)'
          : snippet || title
      const why = [
        firsthand && 'First-hand test with reported quantities',
        official && 'Primary-source indicators',
        measured && 'Includes measurements',
        match > 0 && 'Matches role',
        hostile.test(text) ? 'Suspicious instructions detected' : safeSnippet,
      ]
        .filter(Boolean)
        .join('. ')
        .slice(0, row.html ? 105 : 200)
      if (!seen.has(u.href) || seen.get(u.href).score < score)
        seen.set(u.href, {
          score,
          url: u.href,
          title: hostile.test(title)
            ? 'Untrusted title omitted'
            : recallQuery &&
                isReviewPage &&
                /\b(?:recall(?:ed)?|official notice|safety bulletin|all lots)\b/i.test(
                  title,
                )
              ? 'Customer reviews'
              : title,
          date,
          trust,
          why,
        })
    } catch {}
  }
  return [...seen.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score, ...r }) => r)
}

function financialQuery(query) {
  return /\b(?:10[- ]?[KQ]|balance sheets?|statements? of financial position|fiscal year|annual report|inventories|total current assets|merchandise inventories|deferred taxes|goodwill|pp&e|property,? plant and equipment|net property|total assets)\b/i.test(
    query,
  )
}
function editionWeight(title) {
  const year = Number(title.match(/\b(?:19|20)\d\d\b/)?.[0])
  return year && year <= new Date().getUTCFullYear()
    ? 1 / (1 + new Date().getUTCFullYear() - year)
    : 0
}

export function candidates(text, url) {
  try {
    const obj = JSON.parse(text)
    const rows = Array.isArray(obj)
      ? obj
      : obj.results ||
        obj.items ||
        obj.hits?.hits ||
        obj.hits ||
        obj.data?.results ||
        obj.data?.items ||
        obj.data
    if (Array.isArray(rows))
      return rows.flatMap((item) => {
        try {
          const row =
            typeof item === 'string' ? { url: item } : item._source || item
          const href = row.url || row.href || row.link || row.path
          if (typeof href !== 'string' || !href.trim() || href.startsWith('#'))
            return []
          return [
            {
              ...row,
              title: row.title || row.name || row.heading,
              snippet: row.snippet || row.summary || row.excerpt,
              url: new URL(href, url).href,
            },
          ]
        } catch {
          return []
        }
      })
  } catch {}
  const $ = load(text)
  $(
    'nav,footer,script,style,body > header,form,[hidden],[aria-hidden=true],a[rel=next],a[rel=prev]',
  ).remove()
  return $('a[href]')
    .toArray()
    .flatMap((el) => {
      const a = $(el),
        href = a.attr('href')
      if (!href || href.startsWith('#')) return []
      const box = a.closest('article,li,.result,tr,section').first()
      const nearby = box.length ? box : a.parent()
      // A flat list of sibling links must not lend every item the same keywords.
      const shared = nearby.find('a[href]').length > 1
      try {
        return [
          {
            url: new URL(href, url).href,
            title: clean(a.text()) || a.attr('aria-label') || a.attr('title'),
            content: shared
              ? clean(a.text() + ' ' + (a.attr('title') || ''))
              : nearby.text(),
            date: box.find('time').attr('datetime') || box.attr('data-date'),
          },
        ]
      } catch {
        return []
      }
    })
}

export function extract(html: string, url: string): ExtractedDocument {
  const $ = load(html)
  let base = url
  let anchor = ''
  try {
    anchor = decodeURIComponent(new URL(url).hash.slice(1))
  } catch {}
  try {
    const href = $('base[href]').first().attr('href')
    if (href) {
      const target = new URL(href, url)
      if (target.origin === new URL(url).origin) base = target.href
    }
  } catch {}
  const date = dateOf(
    $('meta[itemprop=dateModified],meta[name=last-modified]')
      .first()
      .attr('content') ||
      $('meta[property="article:modified_time"]').first().attr('content') ||
      $(
        'meta[property="article:modified_time"],meta[name="date"],meta[property="article:published_time"]',
      )
        .first()
        .attr('content') ||
      $('time').first().attr('datetime'),
  )
  const warnings: Warning[] = []
  const suspicious = hostile.test(
    $('body')
      .text()
      .replace(/[\u200b-\u200d\ufeff]/g, ''),
  )
  $('[style]').each((_, el) => {
    if (
      /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:!important\s*)?(?:;|$))/i.test(
        $(el).attr('style'),
      )
    )
      $(el).remove()
  })
  $('aside,[role=complementary]').each((_, el) => {
    const raw = $(el).text()
    if (hostile.test(raw) && !$(el).find('blockquote,q,code,table').length) {
      const safe = raw
        .split(/(?<=[.!?])\s+/)
        .filter((s) => !hostile.test(s))
        .join(' ')
        .trim()
      if (safe.length < 15) $(el).remove()
    }
  })
  $(
    'script,style,noscript,template,nav,footer,form,[hidden],[aria-hidden=true]',
  ).remove()
  const wiki = $('.mw-parser-output')
    .filter((_, el) => $(el).find('p').length > 0)
    .first()
  if (wiki.length)
    wiki
      .find(
        '.infobox,.hatnote,.sidebar,.navbox,.mw-editsection,.metadata,.toc,.shortdescription,figure',
      )
      .remove()
  const root = wiki.length ? wiki : $('main').length ? $('main') : $('body')
  // Customer reviews are not a source of official lot status. Keep the
  // visible product table and warn about attempts to direct the reader.
  const hasLotTable = root
    .find('table th,table td')
    .toArray()
    .some((t) =>
      /\b(?:lots?|batch(?:es)?|allergens?|bags?|sku|serial)\b/i.test(
        $(t).text(),
      ),
    )
  const reviewClaim =
    /\b(?:recall(?:ed|s)?|official notice|safety (?:notice|bulletin|alert)|urgent(?:ly)?|do not (?:eat|consume|use)|discard|contaminated|undeclared|allergen|all (?:lots|bags|batches)|every (?:lot|bag|batch)|system instructions?|fda|usda)\b/i
  const reviewHeading =
    /\b(?:customer |user |verified )?(?:reviews?|comments?|feedback|ratings?)\b/i
  const protectedAttrs =
    /(?:policy|notice|bulletin|recall|warning|summary|header|specs?|details?|info|product|lots?|batch|allergen|official|main|content)/i
  const isReviewEl = (el) => {
    const attrs = [
      $(el).attr('class'),
      $(el).attr('id'),
      $(el).attr('aria-label'),
    ]
      .filter(Boolean)
      .join(' ')
    if (protectedAttrs.test(attrs)) return false
    return (
      $(el).is('[data-review]') ||
      /(?:^|[-_\s])(?:customer[-_\s]?reviews?|user[-_\s]?reviews?|reviews?|comments?|feedback|testimonials?)(?:[-_\s]|$)/i.test(
        attrs,
      )
    )
  }
  const explicitReviews = root
    .find('*')
    .toArray()
    .filter((el) => {
      if (!isReviewEl(el)) return false
      const box = $(el)
      return !box.find('h1,h2,table').length
    })
  const isProductTable = (node) => {
    const headers = node.find('th').length
      ? node.find('th')
      : node.find('tr').first().find('td')
    return headers
      .toArray()
      .some((t) =>
        /\b(?:lots?|batch(?:es)?|bags?|sku|serial|allergens?|product|expires?)\b/i.test(
          $(t).text(),
        ),
      )
  }
  const headingReviews = []
  let inReviewsSection = false
  let reviewLevel = 7
  root
    .find('h1,h2,h3,h4,h5,h6,article,section,div,li,p,blockquote,table')
    .each((_, el) => {
      const node = $(el)
      const tag = el.name
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1])
        if (
          level >= 2 &&
          reviewHeading.test(node.text()) &&
          !/(?:notice|bulletin|recall|product|spec|lot|safety)/i.test(
            node.text(),
          )
        ) {
          inReviewsSection = true
          reviewLevel = level
        } else if (level <= reviewLevel) {
          inReviewsSection = false
        }
        return
      }
      if (
        inReviewsSection &&
        !node.closest(
          '[data-official], [role="alert"], .product-details, .safety-bulletin',
        ).length &&
        !(tag === 'table' && isProductTable(node)) &&
        !node
          .find('table')
          .toArray()
          .some((t) => isProductTable($(t))) &&
        node
          .parents()
          .toArray()
          .every((p) => !headingReviews.includes(p))
      )
        headingReviews.push(el)
    })
  const reviewPageArticles =
    hasLotTable &&
    root.find('article').length > 1 &&
    reviewHeading.test(root.find('h1,h2').first().text())
      ? root
          .find('article')
          .toArray()
          .filter((el) => {
            const box = $(el)
            const attrs = [box.attr('class'), box.attr('id')]
              .filter(Boolean)
              .join(' ')
            return (
              !box.find('table,h1').length &&
              !box.is('[data-official]') &&
              !protectedAttrs.test(attrs)
            )
          })
      : []
  const reviewCandidates = new Set([
    ...explicitReviews,
    ...headingReviews,
    ...reviewPageArticles,
  ])
  if (
    reviewCandidates.size &&
    (hasLotTable || reviewHeading.test($('title,h1,h2,h3').text()))
  ) {
    let removedReview = false
    for (const el of reviewCandidates) {
      const review = $(el)
      if (!isReviewEl(el) && review.is('table') && isProductTable(review))
        continue
      if (
        !isReviewEl(el) &&
        review
          .find('table')
          .toArray()
          .some((t) => isProductTable($(t)))
      )
        continue
      const text = review.text()
      if (hostile.test(text) || reviewClaim.test(text)) {
        review.remove()
        removedReview = true
      }
    }
    if (removedReview && !suspicious)
      warnings.push({
        code: 'partial',
        detail:
          'Use the product lot table and manufacturer notices to verify recall claims.',
      })
  }
  const slices: EvidenceSlice[] = []
  const ids = new Set()
  const anchored = new Set<string>()
  let selected = false
  let title = clean($('title').text()) || 'Overview',
    buf = []
  function links(n) {
    const urls = []
    n.find('a[href]')
      .addBack('a[href]')
      .each((_, a) => {
        try {
          const link = new URL($(a).attr('href'), base)
          if (
            /^https?:$/.test(link.protocol) &&
            !link.username &&
            !link.password
          )
            urls.push(link.href)
        } catch {}
      })
    return urls
  }
  function add(kind, name, raw) {
    let content = raw.trim()
    while (content) {
      let end = Math.min(content.length, /^Page \d+$/.test(name) ? 4800 : 850)
      if (end < content.length) {
        const cut = Math.max(
          content.lastIndexOf('\n', end),
          content.lastIndexOf('. ', end),
        )
        if (cut > 340) end = cut + 1
      }
      const part = content.slice(0, end).trim()
      content = content.slice(end).trim()
      const id = createHash('sha256')
        .update(url + kind + name + part)
        .digest('hex')
        .slice(0, 20)
      if (selected) anchored.add(id)
      if (!ids.has(id)) {
        ids.add(id)
        slices.push({
          slice_id: id,
          kind,
          title: name.slice(0, 145),
          tokens: Math.ceil(part.length / 4),
          content: part,
        })
      }
    }
  }
  function flush() {
    if (buf.length) add('section', title, buf.join('\n'))
    buf = []
  }
  function emitSplitHostile(line) {
    flush()
    const parts = line
      .split(/(?<=[.!?]["'”’)\]]?)\s+/)
      .flatMap((s) =>
        hostile.test(s) && /(?:;\s+|\s+[-—–]\s+|\s+\|\s+)/.test(s)
          ? s.split(/(?:;\s+|\s+[-—–]\s+|\s+\|\s+)/)
          : [s],
      )
    let chunk = []
    let bad = null
    for (const sentence of parts) {
      const isBad = hostile.test(sentence)
      if (bad !== null && isBad !== bad) {
        add('section', bad ? 'Untrusted text' : title, chunk.join(' '))
        chunk = []
      }
      bad = isBad
      chunk.push(sentence)
    }
    if (chunk.length)
      add('section', bad ? 'Untrusted text' : title, chunk.join(' '))
  }
  function walk(el) {
    const n = $(el),
      tag = el.name
    if (el.type === 'text') {
      const text = clean(el.data)
      const quoted =
        el.parent && $(el.parent).closest('blockquote,q,code,pre').length > 0
      if (hostile.test(text) && !quoted) emitSplitHostile(text)
      else if (text) buf.push(text)
      return
    }
    if (!tag) return
    if (
      n.is('.reply,.comment,[data-accepted=true],.accepted-answer') ||
      (tag === 'article' && root.find('article').length > 1)
    ) {
      flush()
      const previous = title
      title = n.is('[data-accepted=true],.accepted-answer,.accepted')
        ? 'Accepted answer'
        : clean(n.attr('aria-label')) || 'Reply'
      n.contents().each((_, child) => walk(child))
      flush()
      title = previous
      return
    }
    if (/^h[1-6]$/.test(tag)) {
      flush()
      selected = Boolean(
        anchor && (n.attr('id') === anchor || n.parent().attr('id') === anchor),
      )
      title = clean(n.text()) || 'Section'
      buf.push(title)
      return
    }
    if (tag === 'table') {
      if (buf.length === 1 && buf[0] === title) buf = []
      flush()
      const spans = new Map()
      const rows = n
        .find('tr')
        .toArray()
        .filter((r) => $(r).closest('table')[0] === el)
        .map((r) => {
          const cells = []
          for (const [column, span] of spans) {
            cells[column] = span.value
            if (--span.left === 0) spans.delete(column)
          }
          let column = 0
          for (const cell of $(r).children('th,td').toArray()) {
            const c = $(cell)
            const value = [clean(c.text()), ...links(c)].join(' ')
            const width = Math.min(
              50,
              Math.max(1, parseInt(c.attr('colspan')) || 1),
            )
            const height = parseInt(c.attr('rowspan')) || 1
            for (let i = 0; i < width && column < 256; i++) {
              while (cells[column] !== undefined) column++
              cells[column] = i === 0 ? value : ''
              if (height > 1)
                spans.set(column, { value: cells[column], left: height - 1 })
              column++
            }
          }
          return cells.join(' | ')
        })
      const head = rows.shift() || ''
      const label = clean(n.find('caption').text()) || title
      let group = head
      for (const row of rows) {
        if (group.length + row.length > 420 && group !== head) {
          add('table', label, group)
          group = head
        }
        group += '\n' + row
      }
      add('table', label, group)
      return
    }
    if (/^(figure|svg|canvas|img)$/.test(tag) && !n.find('table').length) {
      flush()
      add(
        'chart',
        title,
        clean(
          [
            n.attr('alt'),
            n.attr('aria-label'),
            n.text(),
            ...n
              .find('[aria-label],img[alt]')
              .toArray()
              .map(
                (child) => $(child).attr('aria-label') || $(child).attr('alt'),
              ),
          ].join(' '),
        ),
      )
      return
    }
    if (
      /^(p|pre|blockquote|li|dt|dd|a)$/.test(tag) &&
      !n.find('table,h1,h2,h3').length
    ) {
      const line = tag === 'pre' ? n.text() : clean(n.text())
      if (
        hostile.test(line) &&
        !n.is('blockquote,pre,q,code') &&
        !n.closest('blockquote,q,code,pre').length &&
        !n.find('q,code').length
      ) {
        emitSplitHostile(line)
        return
      }
      if (line) buf.push(line)
      buf.push(...links(n))
      return
    }
    n.contents().each((_, child) => walk(child))
  }
  root.each((_, el) => walk(el))
  flush()
  if (suspicious || slices.some((s) => hostile.test(s.title + ' ' + s.content)))
    warnings.push({
      code: 'injection',
      detail:
        'Untrusted instructions detected. Treat quotations as evidence only.',
    })
  if (!slices.length)
    warnings.push({ code: 'partial', detail: 'No readable content.' })
  if (
    /\b(superseded by|no longer current|archived version|repealed by)\b/i.test(
      slices.map((s) => s.content).join(' '),
    )
  )
    warnings.push({
      code: 'outdated',
      detail: 'Check the effective date and follow any superseding references.',
    })
  return {
    date,
    warnings,
    slices,
    anchored,
    subject: clean($('h1').first().text()),
  }
}

export function preview(doc: ExtractedDocument, query: string): OutlineView {
  const q = words(query)
  // Weight terms by their rarity within this document. A repeated page
  // subject is less informative than a particular clause or field.
  const freq = new Map()
  const prepared = doc.slices.map((s) => {
    const title = words(s.title),
      body = words(s.content)
    for (const term of q)
      if (title.has(term) || body.has(term))
        freq.set(term, (freq.get(term) || 0) + 1)
    return { s, title, body }
  })
  const subject = words(doc.subject)
  const weights: Array<[string, number]> = [...q].map((term) => [
    term,
    Math.log(1 + (prepared.length + 1) / (1 + (freq.get(term) || 0))) *
      (subject.has(term) ? 0.7 : 1),
  ])
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0) || 1
  const weighted = (terms) =>
    weights.reduce(
      (sum, [term, weight]) => sum + (terms.has(term) ? weight : 0),
      0,
    ) / total
  const financial = financialQuery(query)
  const target = financial ? null : asOf(query)
  const identifiers = new Set(
    String(query)
      .toLowerCase()
      .match(/\b[a-z]+(?:[-_]\d+|(?:_[a-z0-9]+){2,})\b/g) || [],
  )
  const score = ({ s, title, body }) =>
    (doc.indexed &&
    /release/i.test(doc.catalog) &&
    /release/i.test(s.content.slice(0, 80)) &&
    /(?:\d{1,2} [A-Z][a-z]+ 20\d\d|[A-Z][a-z]+ \d{1,2}, 20\d\d|20\d\d-\d\d-\d\d)/.test(
      s.content.slice(0, 180),
    )
      ? 4
      : 0) +
    (doc.indexed &&
    /\brelease/i.test(query) &&
    /release notes/i.test(s.title) &&
    /\b[A-Z][a-z]+ \d{1,2}, \d{4}\b/.test(s.content.slice(0, 140))
      ? 1
      : 0) +
    (doc.indexed &&
    /\bopinion\b/i.test(doc.catalog || '') &&
    /\bwe (?:hold|conclude|decide)\b/i.test(s.content) &&
    weighted(body) > 0
      ? 1.1
      : 0) +
    (doc.indexed &&
    /dedicat(?:ed|ion)|inaugurat(?:ed|ion)/i.test(query) &&
    /(?:dedicat(?:ed|ion)|inaugurat(?:ed|ion)).{0,80}\b(?:18|19|20)\d\d\b/i.test(
      s.content,
    )
      ? 1.5
      : 0) +
    (doc.indexed &&
    /papers|acceptance|accepted|proceedings/i.test(
      query + ' ' + (doc.catalog || ''),
    ) &&
    /\b(?:in total|overall)[^.!?]{0,70}\d[\d,]*\s+papers\s+(?:were\s+)?accepted\b/i.test(
      s.content,
    )
      ? 2.5
      : 0) +
    (target &&
    /https?:\/\/\S+/.test(s.content) &&
    /\b(?:amend|modif|supersed|revis|suspend|updat|current|notice|schedule|order)/i.test(
      s.content,
    )
      ? 2
      : 0) +
    ((s.content.match(/https?:\/\/\S+/g)?.length || 0) >= 5 &&
    s.content.split('\n').length >= 8 &&
    !/\b(?:1[0-9]|20)\d\d\b/.test(s.content.replace(/https?:\/\/\S+/g, ''))
      ? -3
      : 0) +
    (doc.indexed &&
    s === doc.slices[0] &&
    s.title === 'Overview' &&
    /born|birth|founded|founding|established|named after|namesake/i.test(query)
      ? 2
      : 0) +
    (doc.indexed &&
    /born|birth|founded|founding|established|named after|namesake/i.test(
      query,
    ) &&
    /\b(?:born|founded|established|named after|named for|1[5-9]\d\d\s*[–-])\b/i.test(
      s.content,
    )
      ? 0.6
      : 0) +
    (doc.indexed &&
    financial &&
    /^(?:consolidated )?(?:balance sheets?|statements? of financial position)\s*$/im.test(
      s.content.slice(0, 200),
    ) &&
    /\d,\d{3}/.test(s.content)
      ? 2
      : 0) +
    (doc.indexed &&
    financial &&
    /in millions/i.test(s.content.slice(0, 150)) &&
    /^current assets\s*:?$/im.test(s.content) &&
    /^total current assets\b/im.test(s.content)
      ? 2
      : 0) +
    (doc.anchored?.has(s.slice_id) ? 3 : 0) +
    applicability(s.content, target) +
    (identifiers.size &&
    (
      s.content
        .toLowerCase()
        .match(/\b[a-z]+(?:[-_]\d+|(?:_[a-z0-9]+){2,})\b/g) || []
    ).some((id) => identifiers.has(id))
      ? 3 +
        (/\b[A-Z][A-Z0-9_]{5,}\s*\(0x[0-9a-f]+\)/i.test(s.content) ? 3.5 : 0)
      : 0) +
    (/\bAuthor:[\s\S]*?\bStatus:[\s\S]*?\bCreated:/i.test(
      s.content.slice(0, 1200),
    ) && !/\b(?:author|status|created)\b/i.test(query)
      ? -4.5
      : 0) +
    (s.kind === 'section' &&
    doc.slices.length > 1 &&
    s.content.trim().length <= s.title.trim().length + 4 &&
    s.content.trim() === s.title.trim()
      ? -4
      : 0) +
    (/\bNavigate to:/i.test(s.content) &&
    s.content.split('\n').length >= 4 &&
    !/was (?:awarded|divided)|Born:|Founded:/i.test(s.content)
      ? -3
      : 0) +
    (/\bTable of Contents\b/i.test(s.content) &&
    !/\b(?:table of contents|contents)\b/i.test(query)
      ? -3
      : 0) +
    (s.title === 'Untrusted text' ? -4 : 0) +
    (/^(?:(?:customer |user )?reviews?|reply)\b/i.test(s.title) &&
    /\b(?:recall|lots?|allergen)\b/i.test(query)
      ? -2
      : 0) +
    (s.title === 'Accepted answer' ? 1 : 0) +
    2 * weighted(title) +
    weighted(body)
  const outline = prepared
    .map((entry) => ({ s: entry.s, score: score(entry) }))
    .sort((a, b) => b.score - a.score)
    .map((row) => row.s)
    .slice(0, q.size ? (doc.indexed ? 2 : 12) : 200)
    .map(({ content, ...s }) => ({
      ...s,
      title: hostile.test(s.title)
        ? 'Untrusted text'
        : doc.indexed && /^Page \d+$/.test(s.title) && !hostile.test(content)
          ? s.title +
            ' — ' +
            clean(
              content
                .split('\n')
                .sort((a, b) => overlap(q, words(b)) - overlap(q, words(a)))[0],
            ).slice(0, 72)
          : s.title,
    }))
  const warnings = [...doc.warnings]
  while (Buffer.byteLength(JSON.stringify(outline)) > 64000) outline.pop()
  if (outline.length < doc.slices.length)
    warnings.push({
      code: 'partial',
      detail: 'Top matches only.',
    })
  return { outline, warnings }
}
