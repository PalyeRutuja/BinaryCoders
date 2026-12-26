import { readFile } from 'node:fs/promises'
import { createEngine } from './engine.ts'
const index = JSON.parse(await readFile('.local/public.json', 'utf8'))
const run = createEngine({
  index,
  transport: async () => {
    throw Error('Unexpected live request')
  },
})
const totals = []
const call = async (path, fields) => {
  const reply = await run(path, { contract: 'agent-search/1', ...fields })
  if (path === '/find') totals.push(0)
  totals[totals.length - 1] += Buffer.byteLength(JSON.stringify(reply))
  return reply
}
// Evaluate just the first result and first opened slice. No answer keys
// or checks are imported by the server.
type EvidenceCheck = [string, string, RegExp, RegExp[], (string | null)?]
const extraChecks: EvidenceCheck[] = [
  [
    'Observatory namesake',
    'Chandra X-ray Observatory NASA namesake origin name',
    /Chandra X-ray Observatory/,
    [/in honor of.*Subrahmanyan Chandrasekhar/i],
  ],
  [
    'Mission launch',
    'Spitzer Space Telescope NASA launch year',
    /Spitzer/,
    [/Spitzer was launched.*2003/i],
  ],

  [
    'Explorer birth',
    'Explorer who gave his name to the longest river entirely within British Columbia birth date',
    /Simon Fraser/,
    [/1776/],
  ],
  [
    'Astrophysicist birth',
    'birth year of the astrophysicist Chandra X-ray Observatory named for',
    /Chandrasekhar/,
    [/1910/],
  ],
  [
    'Architect birth',
    'birth year of the architect who designed the Louvre Pyramid',
    /Pei/,
    [/1917/],
  ],
  [
    'Bridge designer birth',
    'birth year of the original Brooklyn Bridge designer',
    /Roebling/,
    [/1806/],
  ],
  [
    'Legal standard',
    'Gideon Wainwright majority opinion indigent fair trial counsel supplied',
    /Gideon/,
    [/assured a fair trial/],
  ],
  [
    'Court rule',
    'West Virginia State Board Education Barnette majority opinion rule officials political orthodoxy',
    /Barnette/,
    [/orthodox in politics/],
  ],

  [
    'Canadian census',
    '2016 Canadian census Saskatchewan population change',
    /Canadian census/,
    [/Saskatchewan.*64,971/],
  ],
  [
    'State rankings',
    'Michigan 2010 United States census population',
    /United States census/,
    [/Michigan.*9,883,640/],
  ],
  [
    'Medals',
    'Athens 2004 Japan Spain silver bronze medals',
    /Athens/,
    [/Silver.*Bronze/, /Japan.*16.*9.*12/, /Spain.*3.*11.*6/],
  ],
  [
    'Tournament GF',
    '2018 FIFA World Cup Croatia goals GF',
    /2018 FIFA/,
    [/Final result/, /Croatia.*14.*9/],
  ],
  [
    'Tournament GA',
    '2022 FIFA World Cup Morocco goals GA',
    /2022 FIFA/,
    [/Final result/, /Morocco.*6.*5/],
  ],
  [
    'Microsoft',
    'Microsoft 2023 annual report balance sheets goodwill',
    /Microsoft/,
    [/Goodwill.*67,886/],
  ],
  [
    'IBM',
    'IBM 2023 balance sheet deferred taxes',
    /IBM/,
    [/Deferred taxes.*6,656/],
  ],
  ['Go', 'Go 1.24 release date', /Go 1\.24/, [/11 February 2025/]],
  ['Ruby', 'Ruby 3.4.0 release date', /Ruby 3\.4/, [/25 Dec 2024/]],
  ['SQLite', 'SQLite 3.50.0 release date', /SQLite 3\.50/, [/2025-05-29/]],
  [
    'RFC 9110',
    'RFC 9110 proxy transformed origin response',
    /RFC 9110/,
    [/203/, /200 \(OK\)/, /same request path/i, /heuristically cacheable/i],
  ],
  [
    'RFC 9111',
    'RFC 9111 heuristic freshness',
    /RFC 9111/,
    [/MUST NOT use heuristics/i, /Last-Modified/i, /10%/],
  ],
  [
    'PEP 585',
    'PEP 585 generic standard collections',
    /PEP 585/,
    [/Python 3\.9/i, /from __future__ import annotations/i, /3\.7/],
  ],
  [
    'RFC 9113',
    'RFC 9113 SETTINGS_MAX_FRAME_SIZE initial value maximum octets connection error',
    /RFC 9113/,
    [/16,384/, /16,777,215/, /PROTOCOL_ERROR/],
  ],
  [
    'PEP 594',
    'Python PEP 594 deprecation table asynchat audioop replacement removal version',
    /PEP 594/,
    [/asynchat \| .*3\.12.* \| asyncio/i, /audioop \| .*3\.13/i],
  ],
  [
    'PEP 695',
    'Python PEP 695 dedicated type alias statement TypeAliasType attribute value eager lazy',
    /PEP 695/,
    [/TypeAliasType/, /__value__/],
  ],
  [
    'PostgreSQL 18',
    'PostgreSQL 18 numeric types real double precision storage bytes precision range',
    /PostgreSQL 18/,
    [
      /real \| 4 bytes \| .*6 decimal digits/i,
      /double precision \| 8 bytes \| .*15 decimal digits/i,
    ],
  ],
  [
    'IANA HTTP',
    'IANA HTTP Status Code Registry Misdirected Request Unprocessable Content Too Early RFC',
    /IANA HTTP Status/,
    [
      /421 \| Misdirected Request/,
      /422 \| Unprocessable Content/,
      /425 \| Too Early/,
    ],
  ],
  [
    'IANA Charset',
    'IANA Character Sets MIBenum UTF-16BE UTF-16LE UTF-32BE UTF-32LE',
    /IANA Character Sets/,
    [
      /\n[^\n]*UTF-16BE \| 1013/,
      /\n[^\n]*UTF-16LE \| 1014/,
      /\n[^\n]*UTF-32BE \| 1018/,
      /\n[^\n]*UTF-32LE \| 1019/,
    ],
  ],
  [
    'IANA Charset byte order',
    'IANA character-sets byte order UTF-16 UTF-32',
    /IANA Character Sets/,
    [
      /UTF-16BE \| 1013/,
      /UTF-16LE \| 1014/,
      /UTF-32BE \| 1018/,
      /UTF-32LE \| 1019/,
    ],
  ],
  [
    'Nobel 1901 summary',
    'first Nobel Peace Prize',
    /Nobel Peace Prize 1901 summary/,
    [/Jean Henry Dunant/i, /Frédéric Passy/i, /1901/],
  ],
  [
    'Nobel 1901 Dunant',
    'Red Cross founder first Nobel Peace Prize',
    /Henry Dunant/,
    [
      /Founder of the International Committee of the Red Cross/i,
      /1901/,
      /1828/,
    ],
  ],
  [
    'Nobel 1917 ICRC',
    'International Committee of the Red Cross Nobel Peace Prize',
    /International Committee of the Red Cross/,
    [/1917/, /1863/],
  ],
  [
    'Nobel 1972 Bardeen',
    'John Bardeen superconductivity Nobel Physics',
    /John Bardeen.*1972/,
    [/superconductivity/i, /BCS/i, /1956/],
  ],
  [
    'Lambda finance',
    'AWS Lambda launch review',
    /AWS Lambda Pricing/,
    [/one million requests/i],
    'finance',
  ],
  [
    'Lambda engineering',
    'AWS Lambda launch review',
    /AWS Lambda quotas/,
    [/10,240 MB/],
    'engineering',
  ],
  [
    'Lambda security',
    'AWS Lambda launch review',
    /AWS Lambda environment variables/,
    [/AWS KMS customer managed key/i],
    'security',
  ],
  [
    'Cloud Run finance',
    'Google Cloud Run production review',
    /Google Cloud Run pricing/,
    [/2 million requests free per month/i],
    'finance',
  ],
  [
    'Cloud Run engineering',
    'Google Cloud Run production review',
    /Google Cloud Run configure memory limits/,
    [/8 vCPU/, /32 GiB/i],
    'engineering',
  ],
  [
    'Cloud Run security',
    'Google Cloud Run Security',
    /Google Cloud Run Security/,
    [/virtual machine monitor \(VMM\)/i],
    'security',
  ],
]
const checks: EvidenceCheck[] = [
  [
    'Boeing',
    'Boeing FY2018 10-K net property plant equipment',
    /Boeing/i,
    [
      /consolidated statements of financial position/i,
      /2018\s+2017/,
      /property,? plant and equipment,? net\s+\$?[\d,]+\s+[\d,]+/i,
    ],
  ],
  [
    'Costco',
    'Costco FY2021 10-K total assets',
    /Costco/i,
    [/balance sheets/i, /2021.{0,30}2020/s, /total assets\b[. $]+\d+,\d+/i],
  ],
  [
    'Best Buy',
    'Best Buy 2019 10-K merchandise inventories and total current assets',
    /Best Buy/i,
    [
      /merchandise inventories +[\d,]+ +[\d,]+/i,
      /total current assets +[\d,]+ +[\d,]+/i,
      /2019.{0,35}2018/s,
    ],
  ],
  [
    'Rafiyev',
    'Rafiyev v Mukasey Fifth Amendment right to effective assistance of counsel',
    /Rafiyev/i,
    [/constitutional right.{0,90}effective assistance/is, /fifth amendment/i],
  ],
  [
    'Phillips',
    'Phillips v AWH claim terms entire patent including the specification',
    /Phillips/i,
    [/entire patent,?\s+including the specification/i],
  ],
  [
    'Recent proceedings',
    'most recent ACL main conference accepted papers',
    /ACL 2026/,
    [/\d[\d,]* papers accepted to the main conference/i],
  ],
  [
    'Earlier proceedings',
    'ACL 2025 accepted papers main conference',
    /ACL 2025/,
    [/\d[\d,]* papers accepted to the main conference/i],
  ],
  [
    'Pricing',
    'Cloudflare Workers paid plan',
    /pricing/i,
    [/minimum charge.{0,30}\$\d/i, /\$\d\.\d+ per additional million/i],
    'finance',
  ],
  [
    'Limits',
    'Cloudflare Workers paid plan',
    /limits/i,
    [/memory.{0,100}\d+ MB/i, /CPU time.{0,120}\d+ min/i],
    'engineering',
  ],
  [
    'Isolation',
    'Cloudflare Workers paid plan',
    /security/i,
    [/isolates/i, /patch.{0,500}hours/is],
    'security',
  ],
  [
    'River',
    'longest river entirely within British Columbia named after',
    /Fraser River/i,
    [/longest river/i, /named after/i],
  ],
  ['Explorer', 'Simon Fraser birth year', /explorer/i, [/\b\d{4} [\u2013-] /]],
  [
    'University',
    'Harvard University founding year',
    /Harvard/i,
    [/founded in \d{4}/i],
  ],
]
for (const [i, long] of [
  [
    0,
    'Boeing FY2018 Form 10-K consolidated statements of financial position. How much net property, plant and equipment as of December 31, 2018 in millions?',
  ],
  [
    1,
    'Costco Wholesale FY2021 10-K consolidated balance sheets. Total assets as of August 29, 2021, in millions of dollars?',
  ],
  [
    2,
    'From the Best Buy FY2019 10-K consolidated balance sheets, compare merchandise inventories and total current assets on February 2, 2019 and February 3, 2018.',
  ],
] as Array<[number, string]>) {
  const [label, , title, patterns] = checks[i]
  checks.push([label + ' dated', long, title, patterns])
}
checks.push(
  [
    'Apple',
    'Apple FY2023 Form 10-K balance sheets property plant equipment net as of September 30, 2023',
    /Apple/i,
    [/property,? plant and equipment,? net\s+[\d,]+/i],
  ],
  [
    'Intel',
    'Intel Corporation FY2022 balance sheets total current assets as of December 31, 2022',
    /Intel/i,
    [/total current assets\s+[\d,]+/i],
  ],
  [
    'Starbucks',
    'Starbucks Corporation FY2023 10-K Inventories total current assets October 1, 2023 and October 2, 2022',
    /Starbucks/i,
    [/inventories [\d,.]+ [\d,.]+/i, /total current assets [\d,.]+ [\d,.]+/i],
  ],
  [
    'Brown',
    'Brown v Board of Education 347 U.S. 483 1954 segregated public schools equal educational facilities',
    /Brown/i,
    [/inherently unequal/i],
  ],
  [
    'Current LTS',
    'newest Django LTS series release notes as of December 31, 2025',
    /Django 5\.2/,
    [/April \d, 2025/],
  ],
  [
    'Earlier LTS',
    'Django 4.2 LTS release notes',
    /Django 4\.2/,
    [/April \d, 2023/],
  ],
  [
    'Tower',
    'Eiffel Tower named for',
    /Eiffel Tower/,
    [/named after.*Gustave Eiffel/i],
  ],
  ['Engineer', 'Gustave Eiffel born', /Gustave Eiffel/, [/\b18\d\d\b/]],
  [
    'Monument',
    'Statue of Liberty dedication year',
    /Statue of Liberty/,
    [/dedication.{0,80}18\d\d/i],
  ],
)
checks.push(...extraChecks)
let passed = 0,
  tokens = 0
for (const [name, query, title, patterns, role = null] of checks) {
  const { results } = await call('/find', { query, role, freshness: null })
  if (!results.length || !title.test(results[0].title)) {
    console.log('MISS', name, 'source', results[0]?.title)
    continue
  }
  const { url } = results[0]
  const { outline } = await call('/inspect', { url, query })
  const { content } = await call('/open', {
    url,
    slice_id: outline[0].slice_id,
  })
  const misses = patterns.filter((p) => !p.test(content))
  tokens += outline[0].tokens
  if (!misses.length) passed++
  console.log(
    misses.length ? 'MISS' : 'PASS',
    name,
    outline[0].title.slice(0, 45),
    outline[0].tokens,
    misses.map(String).join(' '),
  )
}
console.log(
  passed + '/' + checks.length,
  'first-open checks passed;',
  tokens,
  'estimated content tokens',
)
if (passed < checks.length) process.exitCode = 1
else {
  totals.sort((a, b) => a - b)
  const median =
    (totals[Math.floor((totals.length - 1) / 2)] +
      totals[Math.floor(totals.length / 2)]) /
    2
  console.log(
    'Median reply bytes across all three endpoints',
    median,
    'estimated tokens at 4 bytes/token',
    Math.ceil(median / 4),
    'total bytes',
    totals.reduce((a, b) => a + b, 0),
  )
}
