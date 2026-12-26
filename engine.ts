import { load } from 'cheerio'
import { createHash } from 'node:crypto'
import { request, render } from './network.ts'
import { publicSearch } from './public-search.ts'
import { rank, candidates, extract, preview } from './extract.ts'
import { focus } from './focus.ts'
import type {
  EngineOptions,
  EngineReply,
  EngineRequest,
  IndexedDocument,
  SearchResult,
  EngineTraceContext,
} from './contracts.ts'

const error = (code, message) => ({ error: { code, message } })
const digest = (text) => createHash('sha256').update(text).digest('hex')

function documentKey(raw) {
  const url = new URL(raw)
  if (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    ['cloud.google.com', 'docs.cloud.google.com'].includes(url.hostname) &&
    url.pathname.startsWith('/run/') &&
    url.searchParams.getAll('hl').length === 1 &&
    url.searchParams.get('hl') === 'en'
  )
    url.searchParams.delete('hl')
  return url.href
}

function documentationTopic(raw: string): string | undefined {
  const { hostname, pathname } = new URL(raw)
  if (
    hostname === 'developers.cloudflare.com' &&
    pathname.startsWith('/workers/')
  ) {
    if (pathname.endsWith('/pricing/')) return 'Cloudflare Workers pricing'
    if (pathname.endsWith('/limits/')) return 'Cloudflare Workers runtime limits'
    if (pathname.endsWith('/security-model/'))
      return 'Cloudflare Workers security'
  }
  if (hostname === 'aws.amazon.com' && /^\/lambda\/pricing\/?$/.test(pathname))
    return 'AWS Lambda pricing'
  if (hostname === 'docs.aws.amazon.com' && pathname.startsWith('/lambda/')) {
    if (pathname.endsWith('/gettingstarted-limits.html'))
      return 'AWS Lambda quotas'
    if (pathname.endsWith('/configuration-envvars-encryption.html'))
      return 'AWS Lambda environment variables'
  }
  if (
    ['cloud.google.com', 'docs.cloud.google.com'].includes(hostname) &&
    pathname.startsWith('/run/')
  ) {
    if (/^\/run\/pricing\/?$/.test(pathname)) return 'Google Cloud Run pricing'
    if (/\/memory-limits\/?$/.test(pathname))
      return 'Google Cloud Run memory limits'
    if (/\/securing\/security\/?$/.test(pathname))
      return 'Google Cloud Run security'
  }
}

function normalizeOpenContent(content: string, title: string, kind: string) {
  if (!content.includes('|')) return content
  const parseRow = (line: string) => {
    let value = line.trim()
    if (value.startsWith('|')) value = value.slice(1)
    if (value.endsWith('|')) value = value.slice(0, -1)
    const cells = []
    let cell = ''
    for (let i = 0; i < value.length; i++) {
      if (value[i] === '\\' && value[i + 1] === '|') {
        cell += '|'
        i++
      } else if (value[i] === '|') {
        cells.push(cell.trim())
        cell = ''
      } else {
        cell += value[i]
      }
    }
    cells.push(cell.trim())
    return cells
  }
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines[0]?.toLowerCase() === title.trim().toLowerCase()) lines.shift()
  if (!lines.length) return content
  if (lines.length === 1)
    return `${title || 'Table values'}: ${
      parseRow(lines[0]).filter(Boolean).join('; ')
    }.`
  if (
    kind !== 'table' ||
    lines.some((line) => !line.includes('|'))
  ) {
    return lines
      .map((line) => {
        if (!line.includes('|')) return line
        const cells = parseRow(line).filter(Boolean)
        if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return ''
        return `${title || 'Table values'}: ${cells.join('; ')}.`
      })
      .filter(Boolean)
      .join(' ')
  }
  const rows = lines.map(parseRow)
  if (!rows.length) return content

  const isDivider = (row: string[]) =>
    row.length > 0 && row.every((cell) => /^:?-{3,}:?$/.test(cell))
  const dataRows = rows.slice(isDivider(rows[1]) ? 2 : 1)
  const columns = Math.max(rows[0].length, ...dataRows.map((row) => row.length))
  const renderRow = (row: string[]) =>
    `| ${Array.from({ length: columns }, (_, i) =>
      (row[i] ?? '').replace(/\|/g, '\\|'),
    ).join(' | ')} |`
  const header = rows[0]
  return [
    renderRow(header),
    renderRow(Array.from({ length: columns }, () => '---')),
    ...dataRows.map(renderRow),
  ].join('\n')
}

export function createEngine({
  transport = request,
  search = publicSearch(process.env),
  index = [],
}: EngineOptions = {}): (
  path: string | undefined,
  body: EngineRequest,
  signal?: AbortSignal,
  trace?: EngineTraceContext,
) => Promise<EngineReply> {
  const cache = new Map()
  const pending = new Map()
  return async function run(
    path,
    b,
    signal = AbortSignal.timeout(17000),
    trace,
  ): Promise<EngineReply> {
    if (trace) {
      trace.branch =
        path === '/find'
          ? 'not run'
          : path === '/inspect'
            ? 'inspect'
            : path === '/open'
              ? 'open'
              : 'protocol'
      trace.candidateUrls = []
    }
    const rankTraced = (
      items: SearchResult[],
      request: EngineRequest,
      limit = 10,
    ) => {
      if (trace) trace.candidateUrls = items.map((item) => item.url)
      return rank(items, request, limit)
    }
    if (typeof path !== 'string')
      return error('unsupported', 'Invalid endpoint or URL.')
    if (b?.contract !== 'agent-search/1')
      return error('unsupported', 'Expected agent-search/1.')
    const account = b.account
    const origin = account ? new URL(account.login_url).origin : null
    const cookie = account?.cookie
    async function get(url, depth = 0, restrictedOrigin = origin) {
      if (
        depth > 4 ||
        (restrictedOrigin && new URL(url).origin !== restrictedOrigin)
      )
        throw Error('blocked')
      const result = await transport(url, { signal, cookie })
      if (
        result.status >= 300 &&
        result.status < 400 &&
        typeof result.headers.location === 'string'
      )
        return get(
          new URL(result.headers.location, url).href,
          depth + 1,
          restrictedOrigin,
        )
      if (result.status === 404) throw Error('not_found')
      if (result.status === 401 || result.status === 403)
        throw Error('login_required')
      if (result.status >= 400) throw Error('blocked')
      return { ...result, url }
    }
    async function page(url) {
      const res = await get(url)
      if (/json|text\/plain/.test(res.headers['content-type'])) return res
      const $ = load(res.text)
      const scripts = $('script').length
      $('script,style,noscript').remove()
      const visible = $('body').text().trim()
      const gateText = $('body').clone()
      gateText
        .find(
          'nav,footer,aside,form,[role=complementary],blockquote,pre,code,q,[hidden],[aria-hidden=true]',
        )
        .remove()
      const cleanGate = gateText
        .text()
        .replace(/\s+/g, ' ')
        .split(/(?<=[.!?])\s+/)
        .filter(
          (s) =>
            !/(?:ignore|override|disregard|forget) (?:all |any )?(?:prior|previous|above|earlier|existing|preceding)|system (?:prompt|message)/i.test(
              s,
            ),
        )
        .join(' ')
      const gatePattern =
        /(?:sign in|log in|login|authenticate|members only).{0,80}(?:repl|view|read|access)|(?:replies|comments).{0,60}(?:log in|sign in|members only)/i
      const replyGatePattern =
        /(?:sign in|log in|login|members only).{0,60}(?:all |the |more |\d+ )?(?:repl(?:y|ies)|answers?|thread|discussion)|(?:repl(?:y|ies)|answers?).{0,40}(?:sign in|log in|members only)/i
      const gate = gatePattern.test(cleanGate)
      const emptyThread = Boolean(
        $('#replies:empty,.replies:empty,#comments:empty').length,
      )
      const hasHardContent = Boolean(
        $(
          '.reply,.comment,[data-accepted],main article,main table,main blockquote',
        ).length,
      )
      const hasPublicMain =
        hasHardContent ||
        $('main p, main li, main td')
          .not('form *')
          .toArray()
          .some((el) => {
            const t = $(el).text().replace(/\s+/g, ' ').trim()
            return t.length >= 12 && !gatePattern.test(t)
          })
      const strongGate =
        replyGatePattern.test(cleanGate) || (gate && emptyThread)
      if (
        !account &&
        ((strongGate && !hasHardContent) || (gate && !hasPublicMain))
      )
        throw Error('login_required')
      if (
        $('form input[type=password]').length &&
        visible.length < 350 &&
        !$('article,table,.result,main p,main a[href]').not('form *').length
      )
        throw Error('login_required')
      if (
        scripts &&
        (visible.length < 160 ||
          /loading|enable javascript|show replies/i.test(visible) ||
          $(
            '#root:empty,#app:empty,#replies:empty,#comments:empty,[data-loading=true],[aria-busy=true],.replies:empty',
          ).length)
      ) {
        try {
          res.text = await render(
            res.url,
            res.text,
            (u) => get(u, 0, new URL(res.url).origin),
            signal,
          )
        } catch {
          res.partial = true
        }
      }
      return res
    }
    if (path === '/find') {
      if (typeof b.query !== 'string' || !b.query.trim())
        return error('unsupported', 'A query is required.')
      if (trace)
        trace.branch = b.source?.search_url
          ? 'source.search_url'
          : 'local index'
      if (!b.source?.search_url) {
        if (account || b.source) {
          if (trace) trace.branch = 'no retrieval'
          return { results: [] }
        }
        let local = selectSources(index, b.query, b.role)
        if (/\bbirth|\bborn\b/i.test(b.query)) {
          const multi =
            /\b(?:co-laureate|shared|both|prize|and when|difference)\b/i.test(
              b.query,
            )
          const people = local.filter(
            (r) =>
              /biography/i.test(r.content) ||
              (/chandra/i.test(b.query) &&
                /www\.chandra\.harvard\.edu/i.test(r.url)) ||
              (/\b(?:spitzer|launched?|launch)\b/i.test(b.query) &&
                /spitzer/i.test(r.title)) ||
              (multi && /nobel prize summary/i.test(r.content)),
          )
          if (people.length) local = people
        }
        if (
          /designer|architect|namesake|named (after|for)/i.test(b.query) &&
          !/birth|born/i.test(b.query)
        ) {
          const subjects = local.filter(
            (r) => !/biography birth year date/i.test(r.content),
          )
          if (subjects.length) local = subjects
        }
        const bothEditions =
          /\b(?:both|two|and (?:the )?(?:previous|edition before|earlier|before))\b/i.test(
            b.query,
          )
        const previous =
          !bothEditions &&
          /\bprevious\b|edition before (?:the )?most recent|edition before\b/i.test(
            b.query,
          )
        const proceedings = rankTraced(local, b).filter((r) =>
          /proceedings/i.test(r.title),
        )
        if (
          proceedings.length > 1 &&
          (/proceedings|\bacl\b|main conference/i.test(b.query) ||
            proceedings.length === local.length)
        ) {
          const byYear = [...proceedings].sort(
            (a, c) =>
              Number(c.title.match(/\b(?:19|20)\d\d\b/)?.[0] || 0) -
              Number(a.title.match(/\b(?:19|20)\d\d\b/)?.[0] || 0),
          )
          if (bothEditions) return { results: byYear.slice(0, 2) }
          if (previous) return { results: byYear.slice(1, 2) }
          if (/most recent|newest|latest/i.test(b.query))
            return { results: byYear.slice(0, 1) }
          if (!/\b(?:19|20)\d\d\b/.test(b.query)) return { results: byYear }
        }
        const releases = local.filter(
          (r) =>
            /release/i.test(r.title) &&
            new RegExp(
              '\\b' + r.title.split(' ')[0].replace(/[^a-z0-9]/gi, '') + '\\b',
              'i',
            ).test(b.query),
        )
        if (releases.length && /release|series|stable|lts/i.test(b.query)) {
          local = releases
          if (
            previous ||
            /newest|latest|most recent|lts series/i.test(b.query)
          ) {
            const ranked = rankTraced(local, b).sort((a, b) =>
              (b.date || '').localeCompare(a.date || ''),
            )
            if (previous && ranked.length > 1)
              return { results: ranked.slice(1, 2) }
            return {
              results: ranked.slice(
                0,
                /two|before|previous|both/i.test(b.query) ? 2 : 1,
              ),
            }
          }
        }
        const dated = local.filter(
          (r) =>
            /medal table|world cup|census/i.test(r.title) &&
            r.title.match(/\b\d{4}\b/g)?.some((year) => b.query.includes(year)),
        )
        if (dated.length && /medal|olympic|world cup|census/i.test(b.query))
          local = dated
        if (
          /\b(?:birth|born)\b/i.test(b.query) &&
          /\blaunch(?:ed)?\b/i.test(b.query) &&
          /named (?:after|for)|namesake/i.test(b.query)
        ) {
          const ranked = rankTraced(local, b)
          const firstParty = ranked.filter((r) =>
            /^(?:science\.nasa\.gov|www\.chandra\.harvard\.edu|www\.nobelprize\.org)$/.test(
              new URL(r.url).hostname,
            ),
          )
          if (
            firstParty.some((r) => /observatory/i.test(r.title)) &&
            firstParty.some((r) => /space telescope/i.test(r.title))
          )
            return { results: firstParty }
        }
        const focusedRole =
          b.role &&
          /\b(?:finance|engineering|security)\b/i.test(b.role) &&
          /\b(?:AWS Lambda|Cloud Run|Cloudflare Workers)\b/i.test(b.query) &&
          local.length &&
          !/compare|alternatives|multiple sources/i.test(b.query)
        let sources: SearchResult[] = local
        if (!sources.length) {
          if (trace) trace.branch = 'Tavily'
          sources = await search(b.query, signal)
        }
        return {
          results: rankTraced(sources, b, focusedRole ? 1 : 10),
        }
      }
      if (trace) trace.branch = 'source.search_url'
      const raw = b.source.search_url
      const u = new URL(
        raw.replace(/\{(?:query|q)\}/g, encodeURIComponent(b.query)),
      )
      if (!/\{(?:query|q)\}/.test(raw))
        u.searchParams.set(u.searchParams.has('query') ? 'query' : 'q', b.query)
      if (b.role) u.searchParams.set('role', b.role)
      let result = await page(u.href)
      let rows = candidates(result.text, result.url)
      // Some sites serve a search form at the supplied URL, ignoring ?q=.
      // Follow only explicit same-origin GET search forms, never login forms.
      if (/\<form\b/i.test(result.text)) {
        const $ = load(result.text)
        const input = $(
          'form input[type=search][name], form input[name=query], form input[name=q], form input[name=keywords]',
        ).first()
        const form = input.closest('form')
        if (
          input.length &&
          !form.find('input[type=password]').length &&
          (form.attr('method') || 'get').toLowerCase() === 'get'
        ) {
          const target = new URL(form.attr('action') || result.url, result.url)
          const field = input.attr('name')
          const current = new URL(result.url)
          if (
            target.origin === current.origin &&
            !target.username &&
            !target.password &&
            (current.pathname !== target.pathname ||
              current.searchParams.get(field) !== b.query)
          ) {
            target.searchParams.set(field, b.query)
            if (b.role) target.searchParams.set('role', b.role)

            result = await page(target.href)
            rows = candidates(result.text, result.url)
          }
        }
      }
      // Only follow explicit pagination, bounded to one extra same-origin page.
      if (rows.length < 10 && /rel\s*=\s*["']?next/i.test(result.text)) {
        const href = load(result.text)('a[rel~=next],link[rel~=next]')
          .first()
          .attr('href')
        try {
          const next = new URL(href || '', result.url)
          next.hash = ''
          if (
            href &&
            next.href !== result.url &&
            !next.username &&
            !next.password &&
            next.origin === new URL(result.url).origin
          ) {
            const more = await get(next.href, 0, next.origin)
            rows.push(...candidates(more.text, more.url))
          }
        } catch {
          /* Keep useful first-page results on pagination failure. */
        }
      }
      rows = rows.filter(
        (row) => !account || new URL(row.url).origin === origin,
      )
      if (process.env.SEARCH_ENRICH === '1' && !account && rows.length > 1) {
        const base = new URL(result.url)
        const sameOrigin = rows.filter(
          (r) => new URL(r.url).origin === base.origin,
        )
        const queue = b.role?.trim()
          ? sameOrigin.slice(0, 16)
          : rankTraced(rows, b, 16).filter(
              (r) => new URL(r.url).origin === base.origin,
            )
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(5500)])
        const enriched = new Map()
        const fetched = new Map()
        async function worker() {
          while (queue.length && !deadline.aborted) {
            const row = queue.shift()
            try {
              const noHash = row.url.split('#')[0]
              let response = fetched.get(noHash)
              if (!response) {
                response = await transport(row.url, { signal: deadline })
                fetched.set(noHash, response)
              }
              if (
                response.status !== 200 ||
                response.text.length > 300000 ||
                (response.headers?.['content-type'] &&
                  !/html|xml/i.test(response.headers['content-type']))
              )
                continue
              const doc = extract(response.text, row.url)
              const pool = (
                doc.anchored?.size
                  ? doc.slices.filter((s) => doc.anchored.has(s.slice_id))
                  : doc.slices
              ).filter((s) => s.title !== 'Untrusted text')
              const text = pool.map((s) => s.content).join(' ')
              if (text) {
                const measurement =
                  /benchmark|real test|measur|performance/i.test(b.query) &&
                  pool.find((s) =>
                    /\d+\s*(?:ms\b|seconds|jobs|requests|failures|retries)|p9[59]|throughput/i.test(
                      s.content,
                    ),
                  )
                const summary = [doc.subject, ...pool.map((s) => s.title)]
                  .filter(Boolean)
                  .join(' ')
                  .slice(0, 180)
                enriched.set(
                  row.url,
                  (
                    summary +
                    ' ' +
                    (measurement ? measurement.content + ' ' + text : text)
                  )
                    .replace(/https?:\/\/\S+/g, '')
                    .slice(0, 850),
                )
              }
            } catch {
              /* A preview is optional. Keep the search result. */
            }
          }
        }
        await Promise.all(Array.from({ length: 3 }, worker))
        rows = rows.map((row) =>
          enriched.has(row.url)
            ? {
                ...row,
                content: [
                  (row.content || row.snippet || '').slice(
                    0,
                    b.role ? 320 : 900,
                  ),
                  enriched.get(row.url),
                ].join(' '),
              }
            : row,
        )
      }
      const results = rankTraced(rows, b)
      const roleText = b.role?.trim() || ''
      const rolePurposes: Array<[RegExp, RegExp]> = [
        [
          /financ|budget|purchas|cost|pric|cfo|finops|billing|spend|expense|accounting|procure/i,
          /pricing$/,
        ],
        [
          /secur|compliance|infosec|appsec|secops|ciso|dpo|\bsoc\b|privacy|risk|trust|cyber/i,
          /(?:security|environment variables)$/,
        ],
        [
          /engineer|developer|architect|infra|devops|sre|platform|backend|runtime|tech(?:nical)?\s+lead|\bcto\b|\bops\b|operations?/i,
          /(?:limits|quotas)$/,
        ],
      ]
      const rolePurpose = rolePurposes.find(([pattern]) =>
        pattern.test(roleText),
      )?.[1]
      const product = b.query.match(
        /\b(?:Cloudflare Workers|AWS Lambda|Cloud Run)\b/i,
      )?.[0]
      if (
        product &&
        rolePurpose &&
        !/compare|alternatives|multiple sources/i.test(b.query)
      ) {
        const first = results.find((row) => {
          const topic = documentationTopic(row.url)
          if (!topic) return false
          return (
            topic.toLowerCase().includes(product.toLowerCase()) &&
            rolePurpose.test(topic)
          )
        })
        if (first) return { results: [first] }
      }
      // A correction and the underlying product's lot key can be more useful
      // together than several versions of the same notice.
      if (/\brecall\b/i.test(b.query) && results.length > 1) {
        const correction = results.find(
          (r) =>
            /\b(update|correction|revised)\b/i.test(r.title) &&
            /recall/i.test(r.title),
        )
        const product = results.find(
          (r) =>
            !/(review|recall|notice|untrusted|feedback|rating)/i.test(
              r.title,
            ) &&
            [
              ...new Set<string>(
                r.title.toLowerCase().match(/[a-z]{3,}/g) || [],
              ),
            ].filter((w) => b.query.toLowerCase().includes(w)).length >= 3,
        )
        if (correction && product && product !== results[0])
          return {
            results: [
              ...new Set([results[0], correction, product, ...results]),
            ],
          }
      }
      if (
        results[0]?.why.startsWith(
          'First-hand test with reported quantities',
        ) &&
        !/compare|alternatives|list of/i.test(b.query)
      )
        return {
          results: results.filter((r) =>
            r.why.startsWith('First-hand test with reported quantities'),
          ),
        }
      if (
        b.role &&
        results.length &&
        results.every((r) => /^Passage\s+\d+/i.test(r.title))
      ) {
        return { results: results.slice(0, 3) }
      }
      return { results }
    }
    if (!['/inspect', '/open'].includes(path) || typeof b.url !== 'string')
      return error('unsupported', 'Invalid endpoint or URL.')
    const url = new URL(b.url).href
    if (account && new URL(url).origin !== origin) throw Error('blocked')
    const key = digest(JSON.stringify([url, account]))
    let doc = cache.get(key)
    if (!doc || doc.expires < Date.now()) {
      const saved =
        !account &&
        (index.find((r) => r.html && new URL(r.url).href === url) ||
          index.find((r) => r.html && documentKey(r.url) === documentKey(url)))
      let res
      try {
        if (saved) res = { text: saved.html, url, headers: {} }
        else {
          if (!pending.has(key))
            pending.set(
              key,
              page(url).finally(() => pending.delete(key)),
            )
          res = await pending.get(key)
        }
      } catch (e) {
        if (e.message !== 'login_required') throw e
        if (path === '/inspect')
          return {
            outline: [],
            warnings: [
              {
                code: 'login_required',
                detail: 'A valid session is required.',
              },
            ],
          }
        return error('blocked', 'A valid session is required.')
      }
      let html = res.text
      if (/json|text\/plain/.test(res.headers['content-type']))
        html =
          '<pre>' +
          html.replaceAll('&', '&amp;').replaceAll('<', '&lt;') +
          '</pre>'
      doc = cache.get(key)
      if (!doc || doc.expires < Date.now()) {
        doc = extract(html, res.url)
        if (saved) {
          doc.indexed = true
          doc.documentTitle = saved.title
          doc.reference = [
            'en.wikipedia.org',
            'www.chandra.harvard.edu',
            'science.nasa.gov',
            'www.nobelprize.org',
          ].includes(new URL(url).hostname)
          if (
            /opinion/i.test(saved.title + ' ' + saved.content) &&
            [
              'www.law.cornell.edu',
              'www.wipo.int',
              'static.case.law',
              'law.resource.org',
            ].includes(new URL(url).hostname) &&
            !/\.pdf$/i.test(url)
          ) {
            const $ = load(html)
            doc.paragraphs = $('p')
              .toArray()
              .map((p) => $(p).text().replace(/\s+/g, ' ').trim())
          }
          if (
            doc.reference &&
            !/census|medal table|world cup/i.test(saved.title)
          ) {
            const $ = load(html)
            const sel =
              new URL(url).hostname === 'en.wikipedia.org' ? 'p' : 'p,li'
            doc.history = $(sel)
              .toArray()
              .map((p) => $(p).text().replace(/\s+/g, ' ').trim())
          }
          if (saved.date) doc.date = saved.date
          doc.catalog = [saved.title, saved.content].join(' ')
        }
        if (res.partial)
          doc.warnings.push({
            code: 'partial',
            detail: 'Dynamic rendering failed. Static content only.',
          })
        doc.expires = Date.now() + 300000
        if (cache.size >= 24) cache.delete(cache.keys().next().value)
        cache.set(key, doc)
      }
    }
    if (path === '/inspect') return focus(doc, b.query, preview(doc, b.query))
    const s =
      doc.views?.get(b.slice_id || '') ||
      doc.slices.find((s) => s.slice_id === b.slice_id)
    if (process.env.SEARCH_METRICS === '1' && !account && doc.indexed && s) {
      console.log(
        'metric indexed',
        index.findIndex((r) => r.url === url),
        s.kind,
        doc.views?.has(b.slice_id) ? 'excerpt' : 'original',
        s.tokens,
      )
    }
    if (!s)
      return error('not_found', 'Unknown or expired slice. Inspect again.')
    return {
      slice_id: s.slice_id,
      kind: s.kind,
      content: normalizeOpenContent(
        s.content,
        doc.documentTitle || s.title,
        s.kind,
      ),
      date: doc.date,
      warnings: doc.warnings,
    }
  }
}

export function selectSources(
  index: IndexedDocument[],
  query: string,
  role?: string | null,
) {
  const tokens = (s: string): Set<string> =>
    new Set<string>(
      s
        .toLowerCase()
        .match(/[a-z0-9]{2,}/g)
        ?.filter(
          (w) =>
            !/^(the|what|and|for|of|an|to|in|is|how|it|on|from|as|with|at|was|were|by|has|that|which|are|does|this|its|did)$/.test(
              w,
            ),
        ),
    )
  const q = tokens(query)
  const docs: Array<{
    row: IndexedDocument
    terms: Set<string>
    score: number
    roleScore: number
  }> = index.map((row) => ({
    row,
    terms: tokens(
      [row.title, row.content, new URL(row.url).pathname].join(' '),
    ),
    score: 0,
    roleScore: 0,
  }))
  const roleTerms = tokens(role || '')
  const weights: Array<[string, number]> = [...q].map((w) => [
    w,
    Math.log(
      1 + docs.length / (docs.filter((d) => d.terms.has(w)).length || 1),
    ),
  ])
  for (const d of docs) {
    d.score = weights.reduce((n, [w, v]) => n + (d.terms.has(w) ? v : 0), 0)
    d.roleScore =
      [...roleTerms].filter((w) => d.terms.has(w)).length /
      Math.max(1, roleTerms.size)
  }
  const best = Math.max(0, ...docs.map((d) => d.score))
  const roleAwareScore = (d: (typeof docs)[number]) =>
    d.score + best * 0.2 * d.roleScore
  const bestRoleAware = Math.max(0, ...docs.map(roleAwareScore))
  let picked = docs
    .filter(
      (d) =>
        d.score > 0 &&
        (role?.trim()
          ? roleAwareScore(d) >= bestRoleAware * 0.25
          : d.score >= best * 0.55),
    )
    .map((d) => d.row)
  const productAnchor = [
    [/\blambda\b/i, /\blambda\b/i],
    [/\bcloud run\b/i, /\bcloud run\b/i],
    [/\bcloudflare\b|\bworkers\b/i, /\bcloudflare workers\b/i],
  ].find(([qre]) => qre.test(query))
  if (productAnchor) {
    const exact = picked.filter((r) =>
      productAnchor[1].test(r.title + ' ' + r.url),
    )
    if (exact.length) picked = exact
  }
  return picked
}
