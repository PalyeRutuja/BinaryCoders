import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { load } from 'cheerio'
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
async function pages(data) {
  const parameters = { data, verbosity: 0, isEvalSupported: false }
  const task = getDocument(parameters)
  try {
    const doc = await task.promise
    let html = '<main>'
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const { items } = await page.getTextContent()
      let text = '',
        y
      for (const item of items) {
        if (!('str' in item) || !item.str) continue
        const next = item.transform[5]
        text +=
          (y !== undefined && Math.abs(next - y) > 3 ? '\n' : ' ') + item.str
        y = next
      }
      html +=
        '<h2>Page ' +
        i +
        '</h2><pre>' +
        escape(text.replace(/[ \t]+/g, ' ').replace(/-\n(?=[a-z])/g, '')) +
        '</pre>'
      page.cleanup()
    }
    return html + '</main>'
  } finally {
    await task.destroy()
  }
}
const rows = JSON.parse(await readFile('catalog.json', 'utf8'))
const snapshots = process.argv.includes('--resume')
  ? JSON.parse(await readFile('.local/partial.json', 'utf8'))
  : process.argv.includes('--extend')
    ? JSON.parse(await readFile('.local/public.json', 'utf8'))
    : []
await mkdir('.local/sources', { recursive: true })
async function build(row) {
  const prior = snapshots.find((s) => s.url === row.url)
  if (prior?.html) {
    row.html = prior.html
    return
  }
  const cache =
    '.local/sources/' + createHash('sha256').update(row.url).digest('hex')
  let data
  if (process.argv.includes('--reuse')) {
    try {
      data = new Uint8Array(await readFile(cache))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  if (!data) {
    const res = await fetch(row.url, { signal: AbortSignal.timeout(180000) })
    if (!res.ok) throw Error(row.title + ' HTTP ' + res.status)
    data = new Uint8Array(await res.arrayBuffer())
    await writeFile(cache, data)
  }
  if (Buffer.from(data.subarray(0, 5)).toString() === '%PDF-')
    row.html = await pages(data)
  else if (data[0] === 0x7b) {
    const obj = JSON.parse(new TextDecoder().decode(data))
    const paras = (obj.casebody?.opinions || [])
      .flatMap((o) => String(o.text || '').split('\n'))
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => '<p>' + escape(p) + '</p>')
      .join('')
    row.html =
      '<main><h1>' + escape(obj.name || row.title) + '</h1>' + paras + '</main>'
  } else {
    const $ = load(new TextDecoder().decode(data))
    $('script,style,nav,footer,form,template,svg,sup.reference').remove()
    row.html = $('main').length
      ? '<main>' + $('main').html() + '</main>'
      : $('body').html()
  }
  if (!row.html || row.html.length < 1500)
    throw Error('Empty document ' + row.title)
  console.log(row.title, row.html.length)
}
const queue = [...rows]
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const row = queue.shift()
      try {
        await build(row)
      } catch (e) {
        delete row.html
        console.error(row.title, e.message)
        process.exitCode = 1
      }
    }
  }),
)
if (process.exitCode)
  await writeFile(
    '.local/partial.json',
    JSON.stringify(rows.filter((r) => r.html?.length >= 1500)),
  )
else await writeFile('.local/public.json', JSON.stringify(rows))
