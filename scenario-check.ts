import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createEngine } from './engine.ts'
const index = JSON.parse(await readFile('.local/public.json', 'utf8'))
const deny = async () => {
  throw Error('This check only uses the local snapshot')
}
const run = createEngine({ index, transport: deny, search: deny })
const call = (path, body) => run(path, { contract: 'agent-search/1', ...body })
async function evidence(query, role = null) {
  const { results } = await call('/find', { query, role })
  const out = []
  for (const { url } of results) {
    const { outline } = await call('/inspect', { url, query })
    const { content } = await call('/open', {
      url,
      slice_id: outline[0].slice_id,
    })
    out.push({ url, content })
  }
  return out
}
const scenarios: Array<[string, RegExp, RegExp[][]]> = [
  [
    'Cloudflare Workers paid plan',
    /^(developers\.)?cloudflare\.com$/,
    [
      [/\$5\b/, /\$0\.30 per additional million/],
      [/128 MB/, /5 min/, /30 seconds/],
      [/isolates/, /patch.*24 hours/i],
    ],
  ],
  [
    'AWS Lambda launch-review',
    /^(?:aws\.amazon\.com|docs\.aws\.amazon\.com)$/,
    [
      [/event functions/i, /one million requests/i, /per month/i],
      [/10,240 MB/],
      [/customer managed key/i, /at rest/i],
    ],
  ],
  [
    'Google Cloud Run production-review',
    /^(?:docs\.)?cloud\.google\.com$/,
    [
      [/Iowa/i, /requests-based/i, /2 million requests free per month/i],
      [/8 vCPU.*32 GiB/i],
      [/boundary.*virtual machine monitor/i],
    ],
  ],
]
for (const [query, host, checks] of scenarios) {
  const urls = new Set()
  for (const [i, role] of ['finance', 'engineering', 'security'].entries()) {
    const [first] = await evidence(query, role)
    assert.match(new URL(first.url).hostname, host)
    urls.add(first.url)
    for (const pattern of checks[i])
      assert.match(first.content, pattern, query + ' ' + role)
  }
  assert.equal(urls.size, 3)
  console.log('PASS', query)
}
const acl = await evidence(
  'How many papers were accepted to the main conference at the most recent ACL, and how many were accepted to the main conference at the edition before? Cite both proceedings front matter.',
)
assert.equal(acl.length, 2)
for (const [i, year] of [2026, 2025].entries()) {
  assert.ok(acl[i].url.includes(String(year)))
  assert.match(
    acl[i].content,
    i === 0
      ? /2,296 papers accepted to the Main Conference/i
      : /1,699 papers accepted to the Main Conference/i,
  )
}
console.log('PASS ACL editions')
const space = await evidence(
  "Which astrophysicist is NASA's Chandra X-ray Observatory named for? Give the astrophysicist's birth year, the Spitzer Space Telescope's launch year, and the difference between those calendar years.",
)
assert.ok(
  space.some((r) => /Chandrasekhar/.test(r.content) && /1910/.test(r.content)),
)
assert.ok(space.some((r) => /Spitzer.*launched.*2003/is.test(r.content)))
console.log('PASS observatory and telescope')
